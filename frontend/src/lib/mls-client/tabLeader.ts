// ─── Multi-tab coordination ───────────────────────────────────────────────
// Only one browser tab holds the WebSocket connection and runs MLS operations. Other tabs run in
// read-only mode and receive message updates via BroadcastChannel (`canari-tab-messages`), which
// also carries outbox coordination: a follower composes and queues, the leader encrypts and sends.
// Tab leadership itself is negotiated on `canari-mls-tab`.
//
// This prevents two tabs from advancing the same MLS ratchet concurrently - which is not a
// theoretical worry. Both tabs load their MLS client from ONE snapshot, so a send from the tab
// whose in-memory ratchet is behind is encrypted at a generation the peer has already consumed and
// is dropped on arrival, silently (WP-MULTITAB-1). Every write path therefore has to be gated, not
// just the socket: `initializeConnection`, and the outbox flush in `utils/chat/outbox.ts`. For the
// same reason a follower PROMOTED to leader must not send from the state it loaded - see the
// promotion handler in `useChatSession.svelte.ts`.
//
// Strategy: prefer the Web Locks API (navigator.locks) which guarantees
// mutual exclusion at the browser level - no read-modify-write race on
// localStorage. Falls back to the heartbeat approach on platforms where
// navigator.locks is unavailable (Tauri WebKitGTK, very old browsers).

import { guardedStorage, guardedStorageRead } from '../utils/browserStorage';
import { Log } from '../utils/Log';
import { leadHoldsInFlight, onLeadHoldsReleased } from './leadHolds';
import { TAB_ID } from '../utils/tabIdentity';
import { onPageDeparture } from '../utils/pageUnload';
import { isTauriRuntime } from '../utils/tauriRuntime';
import { inPageDocument } from '../utils/pageScope';

/**
 * WHAT THIS TAB KNOWS ABOUT LEADERSHIP - three states, because there have always been three.
 *
 * `isTabLeader` was a boolean initialised to `false`, so between page load and the moment the
 * election resolves, every reader was told "another tab is the leader" - which is a claim, and a
 * false one on a single-tab client. `runFlush` believed it, took the follower branch, and broadcast
 * a drain request to a leader that does not exist (WP-OUTBOX-2, seen on A1 after a reload and on a
 * single-tab W1 seven seconds into READ pass 4).
 *
 * **A PREDICATE IS ONLY EVIDENCE FOR THE QUESTION IT WAS WRITTEN TO ANSWER.** "Am I the leader" and
 * "has leadership been decided" differ by exactly this state, and answering the second with the
 * first is the whole defect. Callers that must not act before the answer exists await
 * `whenTabLeadershipDecided()`; callers for which "not the leader" is the safe reading keep
 * `getIsTabLeader()`, which is deliberately unchanged.
 */
export type TabLeadership = 'undecided' | 'leader' | 'follower';

let leadership: TabLeadership = 'undecided';

/**
 * The election for THIS document: in flight, or settled, or `null` before the first call.
 *
 * Holding the promise rather than a boolean is what makes two concurrent callers share one
 * election instead of racing each other for the same lock.
 */
let election: Promise<boolean> | null = null;

/**
 * Resolved the first time the election settles, and never re-armed.
 *
 * A promotion or a demotion afterwards is a TRANSITION between two decided states, not a return to
 * the undecided one: `whenTabLeadershipDecided` answers "is the answer known yet", so once it is,
 * it stays known. Created eagerly at module load so a waiter that arrives before
 * `initTabLeadershipAsync` runs has something to await rather than a null to guard.
 */
let resolveDecided!: (state: 'leader' | 'follower') => void;
function armDecided(): Promise<'leader' | 'follower'> {
  return new Promise<'leader' | 'follower'>((r) => {
    resolveDecided = r;
  });
}
let decided = armDecided();

/**
 * Records the outcome of the election, resolving the first decision for anyone waiting on it.
 *
 * Resolving an already-resolved promise is a no-op, which is exactly the semantics wanted: the
 * later transitions (promotion, demotion, unload) move `leadership` and leave the ANSWERED question
 * answered.
 */
function decide(state: 'leader' | 'follower'): void {
  const before = leadership;
  leadership = state;
  // A document that stops leading stops serving, before anything else moves ({@link SERVING_LOCK}).
  if (state === 'follower') {
    dropServingLock();
    ownClientId = null;
    // A follower is nobody's predecessor: the mark it wrote names a lead it no longer holds.
    if (wroteMark) {
      wroteMark = false;
      clearPredecessorMark();
    }
  }
  resolveDecided(state);
  if (before !== 'undecided' && before !== state)
    notifyLeaderTabChanged(`this tab is now ${state}`);
}

/** Told whenever the tab that leads may have changed - see {@link onLeaderTabChanged}. */
const leaderChangeHandlers = new Set<(why: string) => void>();

/**
 * Registers `handler`, called whenever the tab that leads may have changed: this document's own role
 * moved, or another tab said it took the lead (`leader_promoted`) or is giving it up
 * (`leader_closing`). What a follower handed to the PREVIOUS leader's memory is to be handed again.
 * Returns the removal.
 */
export function onLeaderTabChanged(handler: (why: string) => void): () => void {
  leaderChangeHandlers.add(handler);
  return () => leaderChangeHandlers.delete(handler);
}

function notifyLeaderTabChanged(why: string): void {
  for (const handler of leaderChangeHandlers) {
    // Isolated per subscriber: one that throws must not keep the others from hearing it.
    try {
      handler(why);
    } catch (e) {
      console.warn(`[TAB] a leader-change subscriber threw (${why}): ${String(e)}`);
    }
  }
}

/** Hears another tab's announcements on the election channel, whichever election path created it. */
function hearLeaderAnnouncements(channel: BroadcastChannel): void {
  channel.addEventListener('message', (ev: MessageEvent) => {
    const type = ev.data?.type;
    if (type === 'leader_promoted' || type === 'leader_closing' || type === 'leader_serving') {
      notifyLeaderTabChanged(`another tab sent ${type}`);
    }
    // A page waiting for the lead after its promotion reload follows a tab that serves it - and a
    // page still READING whether one serves remembers it heard one ({@link servingHeard}).
    if (type === 'leader_serving') {
      servingHeard = true;
      stopWaitingForTheLead?.('another tab serves the lead');
    }
  });
}

/** What this tab currently knows: `undecided` until the election resolves, then its side of it. */
export function getTabLeadership(): TabLeadership {
  return leadership;
}

/**
 * Resolves once this tab knows which side of the election it is on.
 *
 * Deliberately NOT a timeout: the election always terminates - every branch of
 * `initTabLeadershipAsync` decides, including the two that decide synchronously - so a deadline here
 * could only ever fire on a client that has no session at all, and would answer with a guess. A
 * caller that hangs on this is a caller whose session never started, which is a defect to see rather
 * than to paper over.
 */
export function whenTabLeadershipDecided(): Promise<'leader' | 'follower'> {
  return decided;
}

let tabChannel: BroadcastChannel | null = null;
let leaderPromotedHandler: (() => void) | null = null;
let leaderDemotedHandler: ((cause: TabDemotionCause) => 'reloads' | void) | null = null;

/**
 * How to get back in the queue after handing leadership over - set by whatever took the lock.
 * Storing the CLOSURE rather than the logger keeps the knowledge where it already is.
 */
let requeueForPromotion: (() => void) | null = null;

/**
 * Returns true if this tab is the active MLS leader (holds the WebSocket).
 *
 * `undecided` reads as `false` here, which is right for every caller that must not WRITE without
 * being sure - and wrong for a caller deciding whether someone ELSE will do the work. That second
 * question is `whenTabLeadershipDecided()`.
 */
export function getIsTabLeader(): boolean {
  return leadership === 'leader';
}

/**
 * Registers a callback invoked when this tab becomes leader after starting as a
 * follower (Web Locks promotion or stale-heartbeat takeover).
 */
export function setTabLeaderPromotedHandler(handler: (() => void) | null): void {
  leaderPromotedHandler = handler;
}

function notifyTabLeaderPromoted(): void {
  leaderPromotedHandler?.();
}

/**
 * Why this document stopped leading, as told to the demotion handler:
 * - `lead-moved`: the lock went to another tab (stolen by a promotion reload, handed to a visible
 *   tab, released at a freeze) while this document may hold a live session - it tears it down;
 * - `session-cannot-serve`: this document's own session ended or never went live (the PIN keypad,
 *   a sign-out, a failed login), so it gave the lead up ({@link setTabLeadEligibility}). There is no
 *   live session to tear down and nothing to reload: it rejoins the election at its next login.
 */
export type TabDemotionCause = 'lead-moved' | 'session-cannot-serve';

/**
 * Registers a callback invoked when this tab loses leadership (another tab took over).
 * The handler should tear down this tab's WebSocket so the MLS ratchet only ever
 * advances in one tab.
 *
 * It returns `'reloads'` when it ends the document: this one then neither requeues nor accepts the
 * lead again, and the page its reload starts runs the election - see {@link handOver}.
 */
export function setTabLeaderDemotedHandler(
  handler: ((cause: TabDemotionCause) => 'reloads' | void) | null
): void {
  leaderDemotedHandler = handler;
}

/**
 * Ends this document's hold on the leader lock: `follower` FIRST, then the release, so nothing this
 * document runs after the lock is gone still believes it leads. Set while the lock is held, `null`
 * otherwise; called by the unload and by a freeze ({@link watchPageLifecycle}), whichever comes first.
 */
let releaseLeaderLock: (() => void) | null = null;

/** This document held the leader lock and released it as it LEFT (see {@link leaderLockReleasedForUnload}). */
let releasedForUnload = false;

/**
 * Whether this document was the leader and LET GO of the lock to unload - at its departure, the
 * `pagehide` that follows a `beforeunload` ({@link leaveTheElection}). From then on it reads as a
 * `follower` - which is right for every write it might still start (a `pagehide` flush that settles
 * after the release): the lock is free, another tab may already be elected and have read the state
 * on disk, and a write landing after that read is the fork the single-writer rule exists to prevent.
 * Read by the log lines of those refusals, so they say what happened rather than call a leader a
 * follower.
 */
export function leaderLockReleasedForUnload(): boolean {
  return releasedForUnload;
}

/**
 * Lets go of the lock this document holds, whatever its role: set for the whole life of a hold, so a
 * hold whose ROLE ended without a release - the lead handed to a visible tab that has not stolen it
 * yet ({@link watchHandover}) - can still be released by a freeze. `null` when nothing is held.
 * Calling it on a hold another tab stole releases nothing (the browser already moved the lock).
 */
let heldLock: (() => void) | null = null;

/**
 * A hold this document's request had is gone: the request rejected, so the lock was STOLEN from it
 * (or never granted). `hold` is that request's own {@link heldLock}, so a rejection of another
 * request - a queued one a freeze withdrew - never forgets a hold that is still this document's.
 */
function forgetHold(hold: (() => void) | null): void {
  if (hold !== null && heldLock === hold) heldLock = null;
}

/**
 * Holds the lock until the departure, a freeze, a give-up or a steal - each of which calls
 * {@link releaseLeaderLock}, or takes the lock away. `onHold` receives this hold's release, so the
 * request that holds it can forget it when it rejects ({@link forgetHold}).
 *
 * NOT ON `beforeunload` (review of #4223): that event is not a departure - an unsaved-changes prompt
 * (`navigation/unsavedChanges.ts`), the map and space editors' prompts and a `mailto:` or `tel:` link
 * fire it and the page stays. Released there, the page went on running as a follower with no request
 * for the lock: another tab led, or none did. The release is now {@link leaveTheElection}'s, at the
 * departure `utils/pageUnload.ts` decides; and a document that dies without one releases the lock
 * by dying, which the browser does for every lock it held.
 */
function holdLeaderLockUntilUnload(onHold: (letGo: () => void) => void): Promise<void> {
  return new Promise<void>((release) => {
    if (!inPageDocument()) {
      release();
      return;
    }
    const letGo = () => {
      if (heldLock === letGo) heldLock = null;
      release();
    };
    heldLock = letGo;
    onHold(letGo);
    const end = () => {
      if (releaseLeaderLock !== end) return;
      releaseLeaderLock = null;
      decide('follower');
      letGo();
    };
    releaseLeaderLock = end;
  });
}

/**
 * The blocking request this follower holds in the lock's queue, so a freeze can withdraw it. `null`
 * when there is none: a leader, a document leaving, or a request withdrawn by a freeze.
 */
let promotionRequest: AbortController | null = null;
/** A freeze withdrew this follower's queued request: its resume queues it again. */
let requestWithdrawnByFreeze = false;
/** This document's demotion reloads it: it neither queues again nor takes the lead back. */
let leaving = false;
/** This document LEFT (`pagehide` after `beforeunload`): it holds nothing and queues nothing. */
let pageLeft = false;
/** The departure released this document's lead: a `pageshow` after it hands the lead over properly. */
let leadReleasedByDeparture = false;
/** The departure withdrew this follower's queued request: a `pageshow` after it queues again. */
let requestWithdrawnByDeparture = false;
/** This document's election runs on the localStorage fallback (its departure is said, not a lock). */
let electedByLocalStorage = false;
let lifecycleWatched = false;

/**
 * A FROZEN DOCUMENT HOLDS NOTHING (2026-11-10, with the hand-over below).
 *
 * Chromium freezes some hidden pages (Energy Saver freezing), and a frozen page runs no task: it
 * answers no `outbox_flush_request`, posts no relay, and cannot answer a hand-over ask either. Its
 * Web Lock, though, stays held, so every other tab of the account would stay a follower - the shape
 * of the owner's report (a photo queued in a visible follower, unsent while the leader was hidden;
 * on Firefox there, which has no freeze, and which {@link watchHandover} covers). A frozen leader is
 * not a leader.
 *
 * So the lock follows the lifecycle, from the browser's own events and never from a clock:
 * - **`freeze`** (and `pagehide` into the back/forward cache, the other way a document stops running
 *   while it exists): a LEADER becomes a follower and releases the lock, which the browser grants at
 *   once to the next queued tab; its demotion handler closes its socket and schedules its reload,
 *   which runs when the page is resumed. Chrome's own guidance for `freeze` is "release any held Web
 *   Locks" (developer.chrome.com/docs/web-platform/page-lifecycle-api, the Frozen state). A FOLLOWER
 *   withdraws its queued request, since a lock granted to a frozen page would be held by a document
 *   that cannot run the promotion.
 * - **`resume`** / **`pageshow` from the cache**: a follower whose request a freeze withdrew queues it
 *   again; a former leader is already on its way out (its reload).
 *
 * THE SINGLE WRITER HOLDS ACROSS IT: `follower` is decided synchronously inside the freeze handler,
 * before the release, and every MLS write reads it at its last synchronous step (the send's
 * `refusesCommitsHere` before the encrypt, the commit guards), so a continuation that resumes in the
 * old document after the lock moved refuses instead of writing on a stale copy. The tab granted the
 * lock reloads before it serves (its promotion), so it reads the state as the old leader left it.
 *
 * What this does NOT cover: a leader whose main thread is wedged (it runs no handler at all), and
 * an engine that suspends a page without dispatching `freeze` (only Chromium dispatches it): there
 * is no event to act on, and a clock would be a guess about a live document.
 */
function watchPageLifecycle(log: (msg: string) => void): void {
  if (lifecycleWatched || !inPageDocument()) return;
  lifecycleWatched = true;
  const suspend = (cause: string) => {
    if (leadership === 'leader' && releaseLeaderLock) {
      log(
        `[TAB] Page suspended by the browser (${cause}) while leading - the lock is released so a tab that can run takes the lead.`
      );
      releaseLeaderLock();
      // A document whose demotion does not reload it (no session yet) queues again here - and a
      // request queued by a frozen page is withdrawn below like any other.
      handOver();
    }
    if (promotionRequest) {
      log(
        `[TAB] Page suspended by the browser (${cause}) while waiting for the lead - the request is withdrawn until it resumes.`
      );
      const request = promotionRequest;
      promotionRequest = null;
      requestWithdrawnByFreeze = true;
      request.abort();
    }
    // A LEAD HANDED OVER AND NOT TAKEN YET: this document is a follower already, but the lock is
    // still its own until the asker steals it - and an asker that closed, or reloads, never will.
    // Held by a frozen page, it would leave every tab a follower until this one is thawed. After
    // the withdrawal above, so the release cannot grant the lock to this page's own request.
    if (heldLock && leadership !== 'leader') {
      log(
        `[TAB] Page suspended by the browser (${cause}) holding a lead it handed over and nobody took yet - the lock is released.`
      );
      heldLock();
    }
  };
  const resume = (cause: string) => {
    if (!requestWithdrawnByFreeze) return;
    requestWithdrawnByFreeze = false;
    if (leaving || leadership === 'leader') return;
    log(`[TAB] Page resumed (${cause}) - queueing for the lead again.`);
    queueForPromotion(log);
  };
  document.addEventListener('freeze', () => suspend('freeze'));
  document.addEventListener('resume', () => resume('resume'));
  window.addEventListener('pagehide', (e) => {
    if ((e as PageTransitionEvent).persisted) suspend('pagehide into the back/forward cache');
    // A NON-PERSISTED `pagehide` ALWAYS MEANS THE DOCUMENT IS GOING (review of #4251): the model in
    // `utils/pageUnload.ts` reads it as LEFT only after a `beforeunload`, and a click during a slow
    // navigation lifts that - the page then left still holding the lead. Released here too; the
    // departure listener's own call is the same, and the second is a no-op.
    // NEVER IN A TAURI WEBVIEW (review of #4251): one document, no other tab to hand the lead to,
    // and its engines' `pagehide` on a backgrounding is unmeasured - released there, the persister's
    // `pagehide` checkpoint would be refused and every return to the app would reload.
    else if (isTauriRuntime()) {
      log(
        '[TAB] Non-persisted pagehide in the Tauri WebView - the lead is kept (one document, no other tab).'
      );
    } else leaveTheElection();
  });
  window.addEventListener('pageshow', (e) => {
    if ((e as PageTransitionEvent).persisted) resume('pageshow from the back/forward cache');
    // After a non-persisted `pagehide` released the lead above, with no `beforeunload` for the
    // departure model to lift: the same answer as its `stayed`, which a second call leaves alone.
    else rejoinAfterDeparture();
  });
}

/**
 * A demotion (the lock stolen by a tab reloading after its promotion): tell the session, and get
 * back in the queue ONLY if this document goes on living. The member's "Prendre la main" that also
 * led here was removed with the follower banner on 2026-11-08: a follower tab now hands its commits
 * to the leader (`tabCommitDelegation.ts`), so no tab ever needs to take the lead over by hand.
 *
 * Handing leadership over is not leaving the election: the tab that took over will close one day,
 * and a document holding no outstanding request is never told - it stays read-only and offline for
 * the rest of its life. But a document whose handler RELOADS it is leaving, and the page the reload
 * starts runs its own election; queueing here as well is what handed the lock back to the leaving
 * document. Only on the Web Locks path, which is what sets the requeue - the localStorage fallback
 * has its own poll.
 *
 * **A DOCUMENT ON ITS WAY OUT TOOK THE LEAD BACK, AND "PRENDRE LA MAIN" LOOPED.** Both handlers
 * reload after 50 ms, and the yielding tab used to requeue at once - so when the tab it yielded to
 * reloaded in turn (a promoted tab reloads to read the MLS state the old leader left), the lock
 * went back to the document that was leaving, which was promoted, marked a promotion reload, and
 * stole the lock from the new page on its next load. Measured on production 2026-09-29, one click:
 * five promotions and five demotions in two seconds, alternating.
 */
function handOver(): void {
  const requeue = requeueForPromotion;
  requeueForPromotion = null;
  clearPromotionReload();
  // Notify the session to close its WebSocket (otherwise the MLS ratchet would advance in two tabs
  // simultaneously) - and learn from its answer whether this document is ending.
  if (leaderDemotedHandler?.('lead-moved') === 'reloads') {
    leaving = true;
    return;
  }
  requeue?.();
}

function ensureTabChannelForLocalStorage(log: (msg: string) => void): void {
  if (tabChannel) return;
  tabChannel = new BroadcastChannel('canari-mls-tab');
  hearLeaderAnnouncements(tabChannel);
  tabChannel.addEventListener('message', (ev: MessageEvent) => {
    if (ev.data?.type === 'leader_closing' && leadership !== 'leader') {
      const delay = Math.random() * 300;
      setTimeout(() => {
        if (leadership === 'leader') return;
        const current = localStorage.getItem(LEADER_KEY);
        if (current && current !== ev.data.tabId) return;
        guardedStorage(
          'tabLeader',
          'claiming the leader key',
          'the claim is not visible to other tabs',
          () => {
            localStorage.setItem(LEADER_KEY, TAB_ID);
          },
          'w'
        );
        guardedStorage(
          'tabLeader',
          'writing the leader heartbeat',
          'other tabs may judge this lead stale',
          () => {
            localStorage.setItem(HEARTBEAT_KEY, String(Date.now()));
          }
        );
        decide('leader');
        startHeartbeat();
        log('[TAB] Previous leader closed - promoted to leader.');
        notifyTabLeaderPromoted();
      }, delay);
    }
  });
}

// ── Web Locks implementation ───────────────────────────────────────────────

/**
 * Set in THIS tab's sessionStorage just before a promoted tab reloads, consumed by the election of
 * the document that reload starts.
 *
 * **A PROMOTION THAT RELOADS GAVE THE LOCK AWAY, AND "PRENDRE LA MAIN" NEVER STUCK.** A promoted
 * tab reloads to pick up the MLS state the old leader left (see the promotion handler in
 * `useChatSession.svelte.ts`), and Web Locks are per-document: the reload releases the lock it was
 * just granted. The tab it took over from had requeued at once (the take-over, removed 2026-11-08), so it was
 * granted the lock back before the reloaded page could ask. Measured on production 2026-09-28, one
 * click on the button:
 *
 *   19:25:33.243  Promoted to leader (Web Locks)          <- the take-over works
 *   19:25:33.243  Leader promoted - reloading ...          <- ...and gives the lock away
 *   19:25:33.991  Another tab is active - read-only mode   <- the old leader has it again
 *   19:25:34.249  Promoted to leader / reloading ...       <- and the two trade it once more
 *   19:25:35.297  Another tab is active - read-only mode
 *
 * The reload is the same tab continuing, so its election WAITS IN THE QUEUE for the lock instead of
 * giving up at once - but it never STEALS it (fourth review of #4053, M1). It used to: a steal ignored
 * whatever the holder was doing, and two tabs promoted in place reload one after the other, so the
 * second page's steal took the lock from the first page, already loaded as the leader and possibly in
 * the middle of an external join or a group's first publish - a fork or a ghost leaf. Now it waits
 * only while NO tab serves the lead ({@link SERVING_LOCK}), and follows the tab that does
 * ({@link waitForTheLead}). One other page waits likewise - a reload whose predecessor still holds
 * the lock ({@link PREDECESSOR_KEY}); a first load, or any other reload, asks `ifAvailable` and queues
 * as before.
 */
const PROMOTION_RELOAD_KEY = 'canari_tab_promotion_reload';

/**
 * Records that this tab is about to reload BECAUSE it was promoted - call it right before the
 * reload. The document the reload starts waits for the lead while no tab serves it, instead of
 * following a tab that was only promoted in place in between ({@link waitForTheLead}).
 */
export function markPromotionReload(): void {
  try {
    sessionStorage.setItem(PROMOTION_RELOAD_KEY, '1');
  } catch (e) {
    // Said, because the only other symptom is the take-over that does not stick.
    console.warn(
      '[TAB] could not record the promotion reload - the lock may go back to the old leader:',
      String(e)
    );
  }
}

/** Drops the mark: a document that hands the lead over has no promotion left to reclaim. */
function clearPromotionReload(): void {
  guardedStorage(
    'tabLeader',
    'clearing the promotion mark',
    'a stale mark may stay until the tab closes',
    () => {
      sessionStorage.removeItem(PROMOTION_RELOAD_KEY);
    }
  );
}

/** Reads and clears the mark: one reload reclaims once, never for the rest of the tab's life. */
function consumePromotionReload(): boolean {
  return guardedStorageRead(
    'tabLeader',
    'consuming the promotion mark',
    'taken as no reload owed; the tab does not reclaim the lead',
    () => {
      const marked = sessionStorage.getItem(PROMOTION_RELOAD_KEY) !== null;
      sessionStorage.removeItem(PROMOTION_RELOAD_KEY);
      return marked;
    },
    false
  );
}

/**
 * A LEADER THAT SERVES HOLDS A SECOND LOCK, `canari-tab-serving` (fourth review of #4053, M1).
 *
 * The leader lock says who LEADS; it cannot say whose copy of the MLS state is current. A tab promoted
 * in place leads on the copy it loaded as a follower and reloads before it serves
 * (`stateAuthority.promotedSinceLoad`); a tab whose login was handed the lead loads its state AS the
 * leader and serves. Only the second may be followed, and only the second must never lose the lock to
 * a steal: its MLS work (an external join, a group's first publish) is under way.
 *
 * So a document holds this lock exactly while it leads on a copy it loads, or loaded, as the leader:
 * - TAKEN before the lead is decided, by an election grant whose login then loads its state
 *   ({@link initWithWebLocks}, {@link waitForTheLead}), or when a later login of this document is
 *   handed the lead ({@link initTabLeadershipAsync}); then said to the other tabs (`leader_serving`);
 * - DROPPED by {@link decide} the instant this document becomes a follower - before the leader lock
 *   moves on every path that releases it (a give-up, a freeze, an unload, a hand-over);
 * - never taken by a tab promoted in place: it reloads, and its next page takes it if it leads.
 *
 * Read by `navigator.locks.query()`, the browser's own record - never a message that might not come.
 */
const SERVING_LOCK = 'canari-tab-serving';
/** Lets go of the serving lock this document holds; `null` when it holds none. */
let releaseServing: (() => void) | null = null;
/** Ends the wait of a page reloaded after its promotion ({@link waitForTheLead}); `null` otherwise. */
let stopWaitingForTheLead: ((why: string) => void) | null = null;
/**
 * A `leader_serving` was heard since the reloaded page started reading whether a tab serves
 * ({@link aTabServes}). The read is asynchronous and the waiter is armed only after it, so an
 * announcement delivered in between found no waiter: the page then queued behind a tab that serves
 * and its login waited for good (fourth review of #4053, B1). Set by the channel handler, armed
 * before the read, and read right after it - with no task in between, so nothing is lost.
 */
let servingHeard = false;

/**
 * Takes the serving lock (granted at once unless the leader it follows is still dropping it, which
 * {@link decide} does before the leader lock moves), then reports whether this document may serve:
 * `stillOurs` is read once the lock is held, since a hand-over steal may have taken the leader lock
 * meanwhile - a stolen grant drops it again and does not lead.
 */
async function takeServingLock(stillOurs: () => boolean): Promise<boolean> {
  if (!releaseServing) {
    await new Promise<void>((held) => {
      void navigator.locks.request(
        SERVING_LOCK,
        { mode: 'exclusive' },
        () =>
          new Promise<void>((release) => {
            releaseServing = release;
            held();
          })
      );
    });
  }
  if (!stillOurs()) {
    dropServingLock();
    return false;
  }
  return true;
}

/** Releases the serving lock, if this document holds it. */
function dropServingLock(): void {
  const release = releaseServing;
  releaseServing = null;
  release?.();
}

/** Whether a tab serves the lead right now: the browser's own record of the serving lock. */
async function aTabServes(): Promise<boolean> {
  const state = await navigator.locks.query();
  return (state.held ?? []).some((lock) => lock.name === SERVING_LOCK);
}

/** Says this document serves the lead: a page waiting after its promotion reload follows it. */
function announceServing(): void {
  tabChannel?.postMessage({ type: 'leader_serving', tabId: TAB_ID });
  void learnOwnClientId();
}

/**
 * This document's own Web Locks `clientId`, learnt once it holds the leader lock and serves
 * ({@link learnOwnClientId}); `null` otherwise. Written into the predecessor mark at `beforeunload`.
 */
let ownClientId: string | null = null;

/**
 * Reads this document's `clientId` from the browser's own record: while it leads and serves, the held
 * `canari-tab-leader` entry is necessarily its own (one holder). Read again after the answer, since a
 * steal may have moved the lead meanwhile - a document that no longer leads keeps no id.
 */
async function learnOwnClientId(): Promise<void> {
  try {
    const state = await navigator.locks.query();
    const held = (state.held ?? []).find((lock) => lock.name === 'canari-tab-leader');
    if (leadership === 'leader' && releaseServing && held?.clientId) ownClientId = held.clientId;
  } catch (e) {
    // Said, because the only other symptom is a reload that follows its predecessor once.
    console.warn("[TAB] could not read this tab's lock client id:", String(e));
  }
}

/**
 * THE PAGE A RELOAD STARTS WAITS FOR ITS OWN PREDECESSOR'S LOCK, NEVER FOLLOWS IT (review of #4251).
 *
 * The lead is released at the departure (`pagehide` after `beforeunload`, {@link leaveTheElection}).
 * An engine that unloads the old document in another process after the new one committed (Chromium)
 * can run the new page's login BEFORE that `pagehide`: its `ifAvailable` probe found the lock held by
 * its own predecessor, it followed, was granted the lock when the predecessor went, and - promoted in
 * place - reloaded once more. So a SERVING leader writes its `clientId` here at `beforeunload`; it
 * removes it when it stops leading (`decide('follower')`), and NOT when the page proves it stayed: a
 * click during a slow navigation is such a proof, and the page goes all the same. The next document
 * of this tab reads and removes the mark AT ITS MODULE IMPORT ({@link predecessorMark}), and when the
 * lock's holder is that client and its own navigation is a `reload`, its election waits in the queue
 * ({@link waitForTheLead}) instead of probing. It terminates because the predecessor's navigation has
 * committed: the browser releases its locks at its `pagehide` or when it is destroyed. A missing
 * mark, another holder or another navigation type takes the ordinary path.
 *
 * A MARK COPIED INTO ANOTHER TAB (review of #4251): "Duplicate tab" and `window.open` with an opener
 * copy `sessionStorage`, so a mark left by a prompt answered "Stay" can land in a tab whose
 * predecessor is ALIVE. Consumed at import, it is spent by that tab's first document - which runs
 * no election at a login screen - and never reaches a reload of it. And a serving leader whose page
 * stayed says `leader_serving` again ({@link pageStayed}), so any wait aimed at it ends on that fact.
 */
const PREDECESSOR_KEY = 'canari_tab_leader_predecessor';
/** This document wrote the mark: its `decide('follower')` removes it. */
let wroteMark = false;

/** At `beforeunload`: a serving leader names itself to the page that may follow it in this tab. */
function markPredecessor(): void {
  if (leadership !== 'leader' || !releaseServing || ownClientId === null) return;
  try {
    sessionStorage.setItem(PREDECESSOR_KEY, ownClientId);
    wroteMark = true;
  } catch (e) {
    console.warn('[TAB] could not record this leader for the page that follows it:', String(e));
  }
}

/** Removes the mark from this tab's storage. */
function clearPredecessorMark(): void {
  guardedStorage(
    'tabLeader',
    'clearing the predecessor mark',
    'a stale mark may stay until the tab closes',
    () => {
      sessionStorage.removeItem(PREDECESSOR_KEY);
    }
  );
}

/** Reads and removes the mark: one successor reads it, never a later page of this tab. */
function consumePredecessorMark(): string | null {
  return guardedStorageRead<string | null>(
    'tabLeader',
    'consuming the predecessor mark',
    'taken as no predecessor',
    () => {
      const mark = sessionStorage.getItem(PREDECESSOR_KEY);
      sessionStorage.removeItem(PREDECESSOR_KEY);
      return mark;
    },
    null
  );
}

/** Whether this document was started by a reload of the tab (the Navigation Timing record). */
function startedByReload(): boolean {
  try {
    const entry = performance.getEntriesByType('navigation')[0] as
      | PerformanceNavigationTiming
      | undefined;
    return entry?.type === 'reload';
  } catch {
    return false;
  }
}

/** Whether the leader lock is held right now by the client `mark` names - this tab's predecessor. */
async function predecessorHoldsTheLock(mark: string): Promise<boolean> {
  const state = await navigator.locks.query();
  return (state.held ?? []).some(
    (lock) => lock.name === 'canari-tab-leader' && lock.clientId === mark
  );
}

/**
 * An election waiting in the queue: the page a promotion reload starts ({@link waitForTheLead}). Its
 * grant answers the login - the copy is loaded after it, as the leader - unless the wait was ended
 * first, and then the grant is an ordinary promotion.
 */
interface PendingElection {
  /** Takes the answer for this grant: `true` if the login still waits for it. */
  claim(): boolean;
  /** Answers the login (`false` decides `follower`). */
  answer(lead: boolean): void;
  /** Ends the wait, if it still runs: the login follows (`stopWaitingForTheLead`). */
  stop(why: string): void;
}

/**
 * THE PAGE A PROMOTION RELOAD STARTS WAITS FOR THE LEAD WHILE NO TAB SERVES IT - IN THE QUEUE, NEVER
 * BY A STEAL (fourth review of #4053, M1).
 *
 * Its lock was released by the reload, and in that gap the queue may have granted it to another tab
 * promoted in place - which reloads in turn, never serving. So this page queues, and its login waits:
 * - granted while it waits, it LEADS: the login loads its state after the grant, as the leader;
 * - a tab that SERVES appears first (`leader_serving`, a fresh election that won the gap): the wait
 *   ends, this page follows that tab, and its request stays queued as an ordinary promotion.
 *
 * Both end by a fact - a grant, or the serving tab's own announcement made once it holds the serving
 * lock - never a clock. A run of tabs promoted in place each reloads once and is granted in queue
 * order, and the first page granted while it waits serves and ends every other wait.
 */
function waitForTheLead(log: (msg: string) => void): Promise<boolean> {
  return new Promise<boolean>((resolveLeadership) => {
    let waiting = true;
    const election: PendingElection = {
      claim: () => {
        const owed = waiting;
        waiting = false;
        stopWaitingForTheLead = null;
        return owed;
      },
      answer: (lead) => {
        if (!lead) decide('follower');
        resolveLeadership(lead);
      },
      stop: (why) => {
        if (!election.claim()) return;
        log(
          `[TAB] Stops waiting for the lead (${why}) - this page follows; its request stays queued.`
        );
        election.answer(false);
      },
    };
    stopWaitingForTheLead = election.stop;
    queueForPromotion(log, election);
  });
}

/**
 * Handles the rejection of a leader-lock request. A lock STOLEN from under a serving leader demotes
 * it exactly as a take-over does, since the MLS ratchet must never advance in two tabs; any other
 * rejection is a document going away and needs nothing.
 */
function onLeaderLockRejected(e: unknown, log: (msg: string) => void): void {
  if (leadership !== 'leader' || (e as { name?: unknown } | null)?.name !== 'AbortError') return;
  log('[TAB] Leader lock taken by the tab the lead was handed to - handing over.');
  // The lock is no longer this document's: nothing may release it again (a freeze, the unload).
  releaseLeaderLock = null;
  decide('follower');
  handOver();
}

/**
 * Queues a blocking request for the leader lock, to be granted when the holder releases it.
 *
 * TWO PLACES NEED THIS AND ONLY ONE HAD IT. A tab that lost the election queues here and is
 * promoted when the leader closes. A tab DEMOTED by a takeover was left with no request at all -
 * so if the tab that took over then closed, the demoted one stayed read-only and offline for the
 * rest of its life, with nothing on screen to say why. Same end state as the defect above, reached
 * from the other direction, so it gets the same answer rather than a second one.
 *
 * NOT CALLED WHILE THIS DOCUMENT ALREADY HOLDS THE LOCK. Web Locks are per-document, so a request
 * made behind our own hold waits for our own unload - that is the defect
 * `initTabLeadershipAsync` is memoised to prevent, and it must not come back in through here.
 */
function queueForPromotion(log: (msg: string) => void, election?: PendingElection): void {
  if (leaving || pageLeft) {
    election?.stop('this page is leaving');
    return;
  }
  if (!leadEligible) {
    rejoinOwed = true;
    log(
      "[TAB] Not queueing for the lead - this tab's session cannot serve it; it rejoins the election at its next login."
    );
    election?.stop("this tab's session cannot serve");
    return;
  }
  // Withdrawable, so a freeze can take it out of the queue (`watchPageLifecycle`).
  const request = new AbortController();
  promotionRequest = request;
  let hold: (() => void) | null = null;
  let stolen = false;
  void navigator.locks
    .request('canari-tab-leader', { mode: 'exclusive', signal: request.signal }, async () => {
      if (promotionRequest === request) promotionRequest = null;
      // GRANTED, THEN WITHDRAWN: a freeze aborted the request after the browser granted it but
      // before this callback ran - the abort is then ignored. A page that withdrew does not lead:
      // returning releases the lock to the next tab, and its resume queues this page again.
      if (request.signal.aborted) {
        election?.stop('its request was withdrawn');
        return;
      }
      if (leadership === 'leader') return;
      // GRANTED TO A DOCUMENT WHOSE SESSION CANNOT SERVE: its withdrawal raced the grant. It does
      // not lead - returning releases the lock to the next tab - and rejoins at its next login.
      if (!leadEligible) {
        rejoinOwed = true;
        log(
          '[TAB] Lead granted to a tab whose session cannot serve it - passed on to the next tab.'
        );
        election?.stop("this tab's session cannot serve");
        return;
      }
      if (election?.claim()) {
        // GRANTED WHILE ITS LOGIN WAITS (a page reloaded after its promotion): the state is loaded
        // after this answer, as the leader - so this document serves.
        if (!(await takeServingLock(() => !stolen))) {
          election.answer(false);
          queueForPromotion(log);
          return;
        }
        decide('leader');
        log('[TAB] Leadership acquired after the promotion reload (Web Locks).');
        requeueForPromotion = () => queueForPromotion(log);
        announceServing();
        election.answer(true);
      } else {
        // PROMOTED IN PLACE: this copy was loaded as a follower, so it serves nothing - its promotion
        // handler reloads it, and the page that reload starts waits for the lead.
        decide('leader');
        log('[TAB] Promoted to leader (Web Locks).');
        requeueForPromotion = () => queueForPromotion(log);
        tabChannel?.postMessage({ type: 'leader_promoted', tabId: TAB_ID });
        notifyTabLeaderPromoted();
      }

      await holdLeaderLockUntilUnload((letGo) => (hold = letGo));
    })
    .catch((e: unknown) => {
      stolen = true;
      forgetHold(hold);
      onLeaderLockRejected(e, log);
      // Withdrawn before any grant (a freeze, a session that cannot serve): the login stops waiting.
      election?.stop('its request ended');
    });
}

/**
 * A HIDDEN LEADER HANDS THE LEAD TO THE VISIBLE TAB THAT NEEDS IT (owner, Firefox 159, 2026-11-10).
 *
 * The `freeze` hook above is Chromium's alone: Firefox implements no Page Lifecycle events, and
 * Safari none either. On Firefox the owner's visible follower queued a photo that stayed unsent
 * until he brought the HIDDEN leader tab forward - it went out the instant that tab was shown. The
 * hidden leader was not dead: its log shows it receiving socket frames and raising notifications
 * while hidden. What it did not do was finish the send while hidden. Rather than chase each thing a
 * background tab does slowly, the lead goes where the member is - from facts, never a clock:
 *
 * - a FOLLOWER that is VISIBLE and has a message of its own waiting on the leader (the outbox says
 *   so: {@link requestLeaderHandover}) posts `leader_handover_request`;
 * - the LEADER answers it only when it is itself HIDDEN (a visible leader serves, and keeps the
 *   lead): it decides `follower` FIRST, so nothing it resumes into writes again (the send guard,
 *   `refusesCommitsHere` at the encrypt), posts `leader_handover_granted` naming the requester,
 *   and hands over (its socket paused, its reload scheduled);
 * - the requester, and only it, then STEALS the lock (`steal: true`): granting it through the
 *   queue would hand it to whichever tab queued first, possibly another hidden one. Its promotion
 *   reloads it onto the state the old leader left, and that reload reclaims the lock.
 *
 * Portable: a `BroadcastChannel` message is delivered to a background tab that still runs events
 * (the owner's hidden Firefox leader processed socket frames), and a stolen Web Lock is the
 * browser's mutual exclusion, whoever held it. A leader that runs no event at all (frozen, wedged)
 * cannot answer; Chromium's freeze is covered above, a wedged thread is not.
 */
function watchHandover(channel: BroadcastChannel, log: (msg: string) => void): void {
  if (handoverWatched) return;
  handoverWatched = true;
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') handoverAsked = false;
    });
  }
  channel.addEventListener('message', (ev: MessageEvent) => {
    const data = ev.data as { type?: unknown; tabId?: unknown; to?: unknown } | null;
    if (data?.type === 'leader_handover_request' && typeof data.tabId === 'string') {
      answerHandover(data.tabId, channel, log);
      return;
    }
    if (data?.type === 'leader_handover_granted' && data.to === TAB_ID) {
      if (leadership === 'leader' || leaving) return;
      takeHandedOverLead(log);
    }
  });
}

let handoverWatched = false;
/** This page already SAID it asks for the lead in this visible stretch (the ask itself repeats). */
let handoverAsked = false;
/** The tab whose ask waits for this leader's lead holds to settle; `null` when none waits. */
let handoverOwedTo: string | null = null;
/** Removes the hold listener a waiting ask registered. */
let stopAwaitingHolds: (() => void) | null = null;

/**
 * The hidden leader's half of a hand-over: the role ends here and the lock is left for the asker to
 * steal - but NEVER WHILE A LEAD HOLD IS IN FLIGHT (fourth review of #4053, M1). Deciding `follower`
 * makes the write latch refuse every checkpoint, so a hand-over in the middle of an external join or a
 * group's first publish refused the checkpoint its commit was owed: a fork, or a ghost leaf. The ask
 * waits for the holds to settle ({@link onLeadHoldsReleased}, which ends by each operation settling,
 * never by a clock), and is answered then if this document still leads and is still hidden.
 */
function answerHandover(
  asker: string,
  channel: BroadcastChannel,
  log: (msg: string) => void
): void {
  if (leadership !== 'leader' || !releaseLeaderLock) return;
  if (typeof document === 'undefined' || document.visibilityState !== 'hidden') return;
  if (leadHoldsInFlight() > 0) {
    if (handoverOwedTo === null) {
      log(
        `[TAB] Hidden leader asked for the lead by a visible tab (${asker.slice(0, 8)}) while MLS work needs it - answered once that work settles.`
      );
    }
    handoverOwedTo = asker;
    stopAwaitingHolds ??= onLeadHoldsReleased(() => {
      const owed = handoverOwedTo;
      handoverOwedTo = null;
      stopAwaitingHolds?.();
      stopAwaitingHolds = null;
      if (owed !== null) answerHandover(owed, channel, log);
    });
    return;
  }
  log(
    `[TAB] Hidden leader asked for the lead by a visible tab (${asker.slice(0, 8)}) - handing it over.`
  );
  // The lock is the requester's to steal: this document does not release it into the queue,
  // which would grant it to whichever tab queued first. The ROLE ends here; the hold stays
  // until the steal, the unload, or a freeze ({@link heldLock}, `watchPageLifecycle`).
  releaseLeaderLock = null;
  decide('follower');
  channel.postMessage({ type: 'leader_handover_granted', to: asker });
  handOver();
}

/**
 * The requester's half: the lock taken from the hidden leader that granted it - by the one steal left,
 * and only while it holds the SERVING lock (fourth review of #4053, M1). The leader that granted
 * dropped it when it decided `follower`; holding it here proves no tab serves while the steal runs,
 * since an election grant takes it BEFORE deciding to lead ({@link takeServingLock}). Without it, a
 * granting leader frozen or closed before the steal let the lock move on - possibly to a page that
 * then served - and the steal took it from that page. Unavailable, a tab serves: nothing is stolen.
 */
function takeHandedOverLead(log: (msg: string) => void): void {
  void navigator.locks.request(
    SERVING_LOCK,
    { mode: 'exclusive', ifAvailable: true },
    async (serving) => {
      if (serving === null) {
        log('[TAB] Lead handed over, but another tab already serves it - nothing is taken.');
        return;
      }
      await new Promise<void>((stealHeld) => stealHandedOverLead(log, stealHeld));
    }
  );
}

/** The steal itself, under the serving lock {@link takeHandedOverLead} holds until it is granted. */
function stealHandedOverLead(log: (msg: string) => void, stealHeld: () => void): void {
  // This document's own place in the queue is moot once it holds the lock.
  const queued = promotionRequest;
  promotionRequest = null;
  queued?.abort();
  let hold: (() => void) | null = null;
  void navigator.locks
    .request('canari-tab-leader', { mode: 'exclusive', steal: true }, async () => {
      stealHeld();
      if (leadership === 'leader') return;
      // The asker's session stopped being able to serve between its ask and the grant: the lock it
      // stole goes on to the queue (returning releases it) rather than to a tab that cannot serve.
      if (!leadEligible) {
        rejoinOwed = true;
        log(
          '[TAB] Lead handed over to a tab whose session can no longer serve it - passed on to the next tab.'
        );
        return;
      }
      // Its copy was loaded as a follower: promoted in place, it serves nothing until its reload.
      decide('leader');
      log('[TAB] Lead handed over by the hidden leader tab - promoted (Web Locks).');
      requeueForPromotion = () => queueForPromotion(log);
      tabChannel?.postMessage({ type: 'leader_promoted', tabId: TAB_ID });
      notifyTabLeaderPromoted();
      await holdLeaderLockUntilUnload((letGo) => (hold = letGo));
    })
    .catch((e: unknown) => {
      stealHeld();
      forgetHold(hold);
      onLeaderLockRejected(e, log);
    });
}

/**
 * From a FOLLOWER: this tab has something of its own waiting on the leader (a queued message), and
 * the member is looking at it - ask a HIDDEN leader for the lead ({@link watchHandover}). A no-op
 * unless this page is a visible Web Locks follower. Asked on every flush this follower hands over -
 * a visible leader ignores it, and a leader hidden SINCE the last ask answers the next one - and
 * SAID once per visible stretch of this page (the line would otherwise repeat on every trigger).
 */
export function requestLeaderHandover(log: (msg: string) => void): void {
  if (leadership !== 'follower' || leaving || !leadEligible || !tabChannel || !handoverWatched)
    return;
  if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
  if (!handoverAsked) {
    handoverAsked = true;
    log(
      '[TAB] Visible follower with a message waiting on the leader - a hidden leader is asked for the lead (said once while visible).'
    );
  }
  tabChannel.postMessage({ type: 'leader_handover_request', tabId: TAB_ID });
}

/**
 * Tries to become leader using the Web Locks API.
 * - First tab acquires the exclusive lock and is the leader.
 * - Subsequent tabs queue a non-ifAvailable request; they become leaders
 *   automatically when the current lock holder's tab closes.
 * Returns true if this tab immediately became leader.
 */
async function initWithWebLocks(log: (msg: string) => void): Promise<boolean> {
  if (!tabChannel) {
    tabChannel = new BroadcastChannel('canari-mls-tab');
    hearLeaderAnnouncements(tabChannel);
  }
  watchPageLifecycle(log);
  watchHandover(tabChannel, log);

  // Read at this document's import (`predecessorMark`), and spent here: it speaks to ONE election.
  const predecessor = predecessorMark;
  predecessorMark = null;
  if (consumePromotionReload()) {
    // Read AFTER the channel listens, so a tab that starts serving later is heard
    // (`leader_serving`), and one that serves already is in the browser's record. A tab heard
    // serving WHILE the read runs counts too: the waiter below is not armed yet to hear it.
    servingHeard = false;
    const serves = await aTabServes();
    if (!serves && !servingHeard) {
      log(
        '[TAB] Reloaded after a promotion - waiting in the queue for the lead, which no tab serves.'
      );
      const lead = await waitForTheLead(log);
      if (!lead) log('[TAB] Another tab is active - read-only mode (Web Locks).');
      return lead;
    }
    log(
      '[TAB] Reloaded after a promotion, but another tab serves the lead - this page follows it.'
    );
  } else if (
    predecessor !== null &&
    startedByReload() &&
    (await predecessorHoldsTheLock(predecessor))
  ) {
    // Not `aTabServes()`: the predecessor still holds the serving lock until its own release.
    log(
      '[TAB] Reloaded while the page it replaces still holds the lead - waiting in the queue for its release.'
    );
    const lead = await waitForTheLead(log);
    if (!lead) log('[TAB] Another tab is active - read-only mode (Web Locks).');
    return lead;
  }
  let hold: (() => void) | null = null;
  let stolen = false;
  const acquired = await new Promise<boolean>((resolveLeadership) => {
    void navigator.locks
      .request('canari-tab-leader', { mode: 'exclusive', ifAvailable: true }, async (lock) => {
        // A session that cannot serve does not lead even on a free lock (its login failed while the
        // election was in flight): returning releases it, and the follower branch below owes the
        // rejoin ({@link queueForPromotion}).
        if (lock === null || !leadEligible) {
          resolveLeadership(false);
          return;
        }
        // The login loads its state after this answer, as the leader: this document serves.
        if (!(await takeServingLock(() => !stolen))) {
          resolveLeadership(false);
          return;
        }
        decide('leader');
        log('[TAB] Leadership acquired (Web Locks).');
        requeueForPromotion = () => queueForPromotion(log);
        announceServing();
        resolveLeadership(true);
        await holdLeaderLockUntilUnload((letGo) => (hold = letGo));
      })
      .catch((e: unknown) => {
        stolen = true;
        forgetHold(hold);
        onLeaderLockRejected(e, log);
        resolveLeadership(false);
      });
  });

  if (!acquired) {
    // THE ELECTION IS OVER FOR THIS TAB AND ITS ANSWER IS `follower`, SO IT IS RECORDED HERE.
    //
    // This line was missing, and this is the branch EVERY REAL BROWSER TAKES - Web Locks is the
    // preferred path, and the localStorage twin below decides on all four of its outcomes. Nothing
    // looked wrong: `getIsTabLeader()` reads `undecided` as false, so read-only mode, the skipped
    // WebSocket and the skipped `initializeConnection` were all correct. The one caller asking the
    // question this state actually answers - `runFlush`, awaiting `whenTabLeadershipDecided()` -
    // hung for ever, and it memoises that wait: a second tab queued every send it was given, told
    // the user it was accepted, and handed none of them to the leader for the rest of its life
    // (TAB-4b, measured 2026-09-05; the entire handover below it was built and never once reached).
    decide('follower');
    log('[TAB] Another tab is active - read-only mode (Web Locks).');

    queueForPromotion(log);
  }

  return acquired;
}

// ── A lead only a session that can serve holds ─────────────────────────────

/**
 * Whether this document's session can serve the lead - see {@link setTabLeadEligibility}. `true`
 * until a session says otherwise: the election itself runs inside a login, which can serve.
 */
let leadEligible = true;
/** This document left the election because its session could not serve: its next login rejoins it. */
let rejoinOwed = false;
/** The logger of this document's election, kept so a rejoin and a step-down say what they do. */
let electionLog: ((msg: string) => void) | null = null;

/**
 * THE LEAD BELONGS TO A TAB THAT CAN SERVE IT (owner, 2026-11-24).
 *
 * The lock used to be held from the login that won it until the document unloaded, whatever became
 * of the session. A leader whose session ended in place - the PIN keypad back up after a failed
 * login, a sign-out, an expired session sent to `/login` by a client-side navigation that unloads
 * nothing - kept the lock while serving nothing, and every gesture a follower handed over was
 * answered `leader-unavailable` ("L'onglet principal de Canari n'est pas pret"): a dead end, since no
 * tab can take the lead from a document that still holds the lock. The same fact let a LOCKED
 * follower be granted the lead when the leader closed, and keep it.
 *
 * So eligibility follows the session, set by the one writer of its flags (`useChatSession`, from the
 * same readiness that tells a follower's request how it will be answered):
 * - `false` (no session that can serve): a LEADER decides `follower` FIRST, then releases the lock to
 *   the queue, where the browser grants it at once to the next tab that asked - and only a tab whose
 *   session can serve is ever in that queue. Its demotion handler is told `session-cannot-serve`:
 *   there is no live session to tear down, so it does not reload. A FOLLOWER withdraws its queued
 *   request. A hold handed over and not yet taken is released too. From then on the document holds
 *   no lock and no request.
 * - `true` again (a login starts): a document that left owes a rejoin and runs the election again,
 *   which the login then awaits as its own (`initTabLeadershipAsync` reads the memo). Running it a
 *   second time is safe HERE and only here: the document holds nothing, so it cannot be its own
 *   rival (the 2026-09-21 rule in `durable-rules`).
 *
 * Decided from durable facts only - the session's flags and the lock's ownership - never from a
 * reply that does not come: no clock. A tab that cannot serve because it is FROZEN or hidden is the
 * freeze and the hand-over above; this is the tab whose own session is gone. Web Locks path only:
 * the localStorage fallback (WebKitGTK) delegates nothing (`not-delegable`), so nothing waits on it.
 */
export function setTabLeadEligibility(eligible: boolean, why: string): void {
  if (leadEligible === eligible) return;
  leadEligible = eligible;
  const log = electionLog;
  // No election ran in this document: it holds nothing and is queued nowhere.
  if (!log) return;
  if (!eligible) {
    giveUpTheLead(why, log);
    return;
  }
  if (!rejoinOwed || leaving) return;
  rejoinOwed = false;
  // No reload gap is waited out here: nothing steals the lock any more, so a login that wins it in
  // another tab's promotion reload serves, and that tab's next page follows it ({@link waitForTheLead}).
  log(`[TAB] This tab's session can serve again (${why}) - it rejoins the election.`);
  election = initWithWebLocks(log);
}

/** The `false` half of {@link setTabLeadEligibility}: this document lets go of everything it holds. */
function giveUpTheLead(why: string, log: (msg: string) => void): void {
  if (leadership === 'leader' && releaseLeaderLock) {
    log(
      `[TAB] This tab's session cannot serve (${why}) while leading - the lock is released so a tab that can serve takes the lead.`
    );
    // It comes back at its next login (a rejoin), never by requeueing on its own.
    requeueForPromotion = null;
    clearPromotionReload();
    rejoinOwed = true;
    // `follower` first, then the lock goes to the queue.
    releaseLeaderLock();
    leaderDemotedHandler?.('session-cannot-serve');
  }
  if (promotionRequest) {
    log(
      `[TAB] This tab's session cannot serve (${why}) - its request for the lead is withdrawn until it can.`
    );
    const request = promotionRequest;
    promotionRequest = null;
    rejoinOwed = true;
    request.abort();
  }
  if (heldLock && leadership !== 'leader') {
    log(
      `[TAB] This tab's session cannot serve (${why}) and still holds a lead it handed over - the lock is released.`
    );
    heldLock();
  }
}

// ── Legacy localStorage/heartbeat fallback ────────────────────────────────

const LEADER_KEY = 'canari_tab_leader';
const HEARTBEAT_KEY = 'canari_tab_leader_heartbeat';
const HEARTBEAT_STALE_MS = 10_000;
let heartbeatInterval: ReturnType<typeof setInterval> | null = null;
let followerPollInterval: ReturnType<typeof setInterval> | null = null;

function startHeartbeat(): void {
  if (heartbeatInterval) clearInterval(heartbeatInterval);
  heartbeatInterval = setInterval(() => {
    if (leadership !== 'leader') {
      if (heartbeatInterval) clearInterval(heartbeatInterval);
      return;
    }
    guardedStorage(
      'tabLeader',
      'writing the leader heartbeat',
      'other tabs may judge this lead stale',
      () => {
        localStorage.setItem(HEARTBEAT_KEY, String(Date.now()));
      }
    );
  }, 4_000);
}

function startFollowerPoll(log: (msg: string) => void): void {
  if (followerPollInterval) return;
  followerPollInterval = setInterval(() => {
    if (leadership === 'leader') {
      clearInterval(followerPollInterval!);
      followerPollInterval = null;
      return;
    }
    const lastHb = parseInt(localStorage.getItem(HEARTBEAT_KEY) ?? '0', 10);
    if (Date.now() - lastHb > HEARTBEAT_STALE_MS) {
      clearInterval(followerPollInterval!);
      followerPollInterval = null;
      const delay = Math.random() * 300;
      setTimeout(() => {
        if (leadership === 'leader') return;
        const hbNow = parseInt(localStorage.getItem(HEARTBEAT_KEY) ?? '0', 10);
        if (Date.now() - hbNow <= HEARTBEAT_STALE_MS) return;
        guardedStorage(
          'tabLeader',
          'claiming the leader key',
          'the claim is not visible to other tabs',
          () => {
            localStorage.setItem(LEADER_KEY, TAB_ID);
          },
          'w'
        );
        guardedStorage(
          'tabLeader',
          'writing the leader heartbeat',
          'other tabs may judge this lead stale',
          () => {
            localStorage.setItem(HEARTBEAT_KEY, String(Date.now()));
          }
        );
        decide('leader');
        startHeartbeat();
        log('[TAB] Crashed leader detected (stale heartbeat) - promoted to leader.');
        notifyTabLeaderPromoted();
      }, delay);
    }
  }, 3_000);
}

async function initWithLocalStorage(log: (msg: string) => void): Promise<boolean> {
  ensureTabChannelForLocalStorage(log);

  const now = Date.now();
  const lastHeartbeat = parseInt(localStorage.getItem(HEARTBEAT_KEY) ?? '0', 10);
  const currentLeader = localStorage.getItem(LEADER_KEY);

  if (!currentLeader || now - lastHeartbeat > HEARTBEAT_STALE_MS) {
    guardedStorage(
      'tabLeader',
      'claiming the leader key',
      'the claim is not visible to other tabs',
      () => {
        localStorage.setItem(LEADER_KEY, TAB_ID);
      },
      'w'
    );
    guardedStorage(
      'tabLeader',
      'writing the leader heartbeat',
      'other tabs may judge this lead stale',
      () => {
        localStorage.setItem(HEARTBEAT_KEY, String(now));
      }
    );
    await new Promise((r) => setTimeout(r, 30));
    if (localStorage.getItem(LEADER_KEY) === TAB_ID) {
      decide('leader');
      startHeartbeat();
      log('[TAB] Leadership acquired (localStorage).');
    } else {
      decide('follower');
      log('[TAB] Race election - another tab won leadership.');
    }
  } else if (currentLeader === TAB_ID) {
    decide('leader');
    startHeartbeat();
  } else {
    decide('follower');
    log('[TAB] Another tab is active - read-only mode (localStorage).');
    startFollowerPoll(log);
  }

  // Its departure (`leader_closing`, the keys cleared, the intervals stopped) is said at the
  // `pagehide` that follows a `beforeunload`, never at the `beforeunload` alone ({@link leaveTheElection}).
  electedByLocalStorage = true;

  return leadership === 'leader';
}

/** The localStorage half of {@link leaveTheElection}: the leader says it goes, and both polls stop. */
function leaveLocalStorageElection(log: (msg: string) => void): void {
  if (leadership === 'leader') {
    log('[TAB] Page left while leading - leader_closing said, so a follower takes the lead.');
    leadReleasedByDeparture = true;
    releasedForUnload = true;
    decide('follower');
    tabChannel?.postMessage({ type: 'leader_closing', tabId: TAB_ID });
    if (localStorage.getItem(LEADER_KEY) === TAB_ID) {
      localStorage.removeItem(LEADER_KEY);
      localStorage.removeItem(HEARTBEAT_KEY);
    }
  }
  if (heartbeatInterval) {
    clearInterval(heartbeatInterval);
    heartbeatInterval = null;
  }
  if (followerPollInterval) {
    clearInterval(followerPollInterval);
    followerPollInterval = null;
  }
}

// -- The departure: the lead is let go when the page LEAVES, never when it only may --

/**
 * A LEADER LETS GO OF THE LEAD WHEN IT LEAVES, AND ONLY THEN (review of #4223, 2026-11-29).
 *
 * The lock used to be released, and the localStorage leader's `leader_closing` said, on
 * `beforeunload`. That event is a question, not a departure: `navigation/unsavedChanges.ts` cancels it
 * through SvelteKit's `nav.cancel`, the map and space editors prompt, a `mailto:` or `tel:` link fires
 * it and the page goes nowhere, and a navigation may be abandoned. The page that led then went on
 * running as a `follower` with no request for the lock: another tab took the lead, or - a sole tab -
 * none led at all, and nobody held the socket nor the MLS state's write right until a reload.
 *
 * So the lead is released at the departure `utils/pageUnload.ts` decides - the `pagehide` (not
 * `persisted`) that follows a `beforeunload` - from one model of "is this page leaving", never a
 * second. At it, this document lets go of everything an election gave it: the lead (`follower` FIRST,
 * then the release, so a `pagehide` flush that settles after it is refused as the unload's, see
 * {@link leaderLockReleasedForUnload}), a queued request (a lock granted to a dying page would be
 * held by a document that cannot run the promotion), and a lead handed over and not yet taken.
 *
 * WHAT THE `beforeunload` RELEASE WAS FOR - a reload's page taking the lead at once - holds: a reload's
 * page whose login runs after the old document's `pagehide` finds the lock free; one whose login runs
 * BEFORE it (Chromium's unload in another process) finds the lock held by its own predecessor, named
 * in the predecessor mark ({@link PREDECESSOR_KEY}), and waits in the queue for that release rather
 * than following. A document that dies with no `beforeunload` before it (a crash, a mobile tab
 * closed) releases nothing itself and needs nothing: the browser's release is the same fact.
 *
 * A `pageshow` after the departure proves the document alive ({@link rejoinAfterDeparture}): a lead
 * it released is handed over as a lost lead is (its session torn down, its copy reloaded, or it
 * queues again), and a request it withdrew is queued again.
 */
function leaveTheElection(): void {
  if (pageLeft) return;
  pageLeft = true;
  const log = electionLog ?? (() => {});
  if (electedByLocalStorage) {
    leaveLocalStorageElection(log);
    return;
  }
  if (leadership === 'leader' && releaseLeaderLock) {
    log(
      '[TAB] Page left while leading - the lock is released for the tab or page that comes next.'
    );
    leadReleasedByDeparture = true;
    releasedForUnload = true;
    releaseLeaderLock();
  }
  if (promotionRequest) {
    const request = promotionRequest;
    promotionRequest = null;
    requestWithdrawnByDeparture = true;
    request.abort();
  }
  // A lead handed over and not taken yet: the asker steals it, or nobody does once this page is gone.
  if (heldLock && leadership !== 'leader') heldLock();
}

/**
 * The page STAYED after a `beforeunload`. A serving leader says `leader_serving` again: a page that
 * read its mark and waits for its release (a copied mark, {@link PREDECESSOR_KEY}) follows it on that
 * fact. The mark itself stays until this document stops leading - a click during a slow navigation is
 * a proof the page stayed, and it leaves all the same. After a departure that was certain
 * (`fromLeft`), this document takes back its place in the election ({@link rejoinAfterDeparture}).
 */
function pageStayed(fromLeft: boolean): void {
  // Only a document that wrote the mark can be the predecessor some page waits on.
  if (wroteMark && leadership === 'leader' && releaseServing) {
    tabChannel?.postMessage({ type: 'leader_serving', tabId: TAB_ID });
  }
  if (fromLeft) rejoinAfterDeparture();
}

/**
 * A `pageshow` after a non-persisted `pagehide`: no engine should deliver it (that `pagehide` means
 * the document is discarded), so it is said as an accusation - and still answered, so no state is
 * one nothing can leave.
 */
function rejoinAfterDeparture(): void {
  if (!pageLeft) return;
  console.warn(
    '[TAB] a pageshow followed a non-persisted pagehide - this document was to be discarded; it rejoins the election.'
  );
  pageLeft = false;
  releasedForUnload = false;
  const log = electionLog ?? (() => {});
  const released = leadReleasedByDeparture;
  const withdrawn = requestWithdrawnByDeparture;
  leadReleasedByDeparture = false;
  requestWithdrawnByDeparture = false;
  if (electedByLocalStorage) {
    log('[TAB] Page shown again after leaving - it follows, and watches the leader again.');
    if (released) leaderDemotedHandler?.('lead-moved');
    startFollowerPoll(log);
    return;
  }
  if (released) {
    // Another tab may have led on the state since: this copy is a lost lead's, handed over as one.
    log('[TAB] Page shown again after releasing the lead to leave - handing over as a lost lead.');
    handOver();
    return;
  }
  if (withdrawn && !leaving && leadership !== 'leader') {
    log('[TAB] Page shown again after leaving - queueing for the lead again.');
    queueForPromotion(log);
  }
}

// From the first import, so the departure is heard by the document whatever its election did.
onPageDeparture({ maybeLeaving: markPredecessor, left: leaveTheElection, stayed: pageStayed });

/**
 * The predecessor mark, read and removed at this document's import - see {@link PREDECESSOR_KEY}. A
 * document that never runs an election (a login screen) still spends it, so a copied mark never
 * reaches a later reload of its tab.
 */
let predecessorMark: string | null = consumePredecessorMark();

// ── Public API ─────────────────────────────────────────────────────────────

/**
 * Elects this tab as leader or follower.
 * Uses Web Locks when available (race-free); falls back to localStorage heartbeat.
 */
/**
 * Elects this tab, ONCE PER DOCUMENT, and hands every later caller the standing answer.
 *
 * **THE ELECTION IS A PROPERTY OF THE DOCUMENT, NOT OF A LOGIN.** It has one production caller -
 * `sessionAuth.ts`'s login - and a login runs more than once in a page's life: a PIN refused, a
 * reset, a new PIN is two of them. Run 1 takes the lock with `ifAvailable` and holds it until
 * unload; run 2 probes, is told `null` BY ITS OWN HOLD, calls `decide('follower')` over run 1's
 * answer, and queues a blocking request that can only be granted by the release it is blocking.
 *
 * Measured on W2, 2026-09-21: `navigator.locks.query()` answered `canari-tab-leader` held by
 * client `BCDAE226...` AND pending for client `BCDAE226...`, in a profile with exactly one page.
 * The tab showed "Messagerie chiffree active dans un autre onglet", read *Hors-ligne*, and listed
 * nothing - permanently. "Prendre la main" (removed 2026-11-08) could not rescue it: `requestLeadershipTakeover` posted on
 * a `BroadcastChannel`, which never delivers to the context that posted, and the only tab that
 * could release the lock is the one asking.
 *
 * So the first call runs the election and every later one awaits it and reads the CURRENT state -
 * not the first call's boolean, which goes stale the moment a follower is promoted.
 */
export function initTabLeadershipAsync(log: (msg: string) => void): Promise<boolean> {
  if (election) return election.then(() => serveIfLeading());
  election = runElection(log);
  return election;
}

/**
 * The answer a LATER login of this document is handed: it loads its state after it, so a lead it is
 * handed is served - the serving lock is taken first ({@link SERVING_LOCK}), and a lead lost meanwhile
 * is answered `false`. Outside Web Locks (one tab, the localStorage fallback) there is nothing to take.
 */
async function serveIfLeading(): Promise<boolean> {
  if (!getIsTabLeader()) return false;
  if (releaseServing || typeof navigator === 'undefined' || navigator.locks == null) return true;
  if (!(await takeServingLock(() => leadership === 'leader'))) return false;
  announceServing();
  return true;
}

/**
 * Whether this document runs in a single-instance Tauri webview, where the election always answers
 * `leader` ({@link runElection}). Exported so a reader that must act BEFORE the login runs the
 * election (the native call-answer drain at a cold start) reads the same rule instead of waiting for
 * an election nobody has started yet.
 */
export function isSingleWebviewRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

async function runElection(log: (msg: string) => void): Promise<boolean> {
  electionLog = log;
  // Single-tab environments (Tauri desktop, service workers without BroadcastChannel)
  // are always leader.
  if (typeof BroadcastChannel === 'undefined') {
    decide('leader');
    return true;
  }

  // Tauri environments (desktop/mobile) are single-instance webviews and should always be leader.
  if (isSingleWebviewRuntime()) {
    decide('leader');
    return true;
  }

  // Prefer Web Locks (race-free, no polling required).
  // happy-dom exposes `locks` on navigator but leaves it null; Tauri WebKitGTK may lack the API.
  if (
    typeof navigator !== 'undefined' &&
    navigator.locks != null &&
    typeof navigator.locks.request === 'function'
  ) {
    return initWithWebLocks(log);
  }

  // Legacy fallback for environments without navigator.locks.
  return initWithLocalStorage(log);
}

/** @internal Resets module state between Vitest cases. */
export function resetTabLeaderStateForTests(): void {
  if (heartbeatInterval) {
    clearInterval(heartbeatInterval);
    heartbeatInterval = null;
  }
  if (followerPollInterval) {
    clearInterval(followerPollInterval);
    followerPollInterval = null;
  }
  try {
    tabChannel?.close();
  } catch (error) {
    // The reference is dropped just below either way; a channel that refuses to close is a defect to see.
    Log.w('tabLeader', 'closing the tab channel failed - the reference is dropped anyway', error);
  }
  tabChannel = null;
  leaderPromotedHandler = null;
  leaderDemotedHandler = null;
  // Back to UNDECIDED, with a fresh promise: a reset returns the module to its pre-election state,
  // and leaving the old one resolved would let the next case await an answer from the previous one.
  leadership = 'undecided';
  decided = armDecided();
  // The memo goes with them, or the next case would be handed the previous case's election.
  election = null;
  requeueForPromotion = null;
  releaseLeaderLock = null;
  heldLock = null;
  promotionRequest = null;
  requestWithdrawnByFreeze = false;
  leaving = false;
  pageLeft = false;
  leadReleasedByDeparture = false;
  requestWithdrawnByDeparture = false;
  electedByLocalStorage = false;
  releasedForUnload = false;
  ownClientId = null;
  wroteMark = false;
  predecessorMark = null;
  clearPredecessorMark();
  leadEligible = true;
  rejoinOwed = false;
  dropServingLock();
  stopWaitingForTheLead = null;
  servingHeard = false;
  handoverOwedTo = null;
  stopAwaitingHolds?.();
  stopAwaitingHolds = null;
  electionLog = null;
  handoverAsked = false;
  // The channel is closed above: the next election's channel needs its own listener.
  handoverWatched = false;
  guardedStorage(
    'tabLeader',
    'clearing the promotion mark',
    'a stale mark may stay until the tab closes',
    () => {
      sessionStorage.removeItem(PROMOTION_RELOAD_KEY);
    }
  );
  guardedStorage(
    'tabLeader',
    'releasing the leader keys',
    'the heartbeat goes stale and another tab takes over',
    () => {
      localStorage.removeItem(LEADER_KEY);
      localStorage.removeItem(HEARTBEAT_KEY);
    }
  );
}

/** @internal Tab id used in leader election (for multi-tab assertions). */
export function getTabLeaderElectionIdForTests(): string {
  return TAB_ID;
}
