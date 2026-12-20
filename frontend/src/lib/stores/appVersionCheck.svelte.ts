import { Log } from '$lib/utils/Log';
import {
  buildAppVersionCheckResult,
  fetchServerAppVersionOnce,
  fetchServerAppVersionReliable,
  isMaintenanceBlockingUser,
  parseServerVersionInfo,
  serverVersionInfoToWire,
  type AppVersionCheckResult,
  type CallsMode,
  type CallAnswerUnlockMode,
  type CheckpointSkipMode,
  type GroupCallsMode,
  type LivesMode,
  type LiveReplaysMode,
  type MailMode,
} from '$lib/utils/appVersion';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { parseRetentionRead, type ServedRetention } from '$lib/legal/retention';
import type { PushMode } from '$lib/admin/pushMode';
import { readMailModeHint, writeMailModeHint } from '$lib/mail/mailModeHint';

const CACHED_SERVER_VERSION_KEY = 'canari:last_server_version_info';
/** The retention durations of the last LIVE answer and WHEN it was read (`{ days, readAt }`). */
const RETENTION_READ_KEY = 'canari:retention_read';

/** The retention durations a LIVE answer of THIS process gave, with when; see {@link serverRetention}. */
let liveRetention = $state<{ days: ServedRetention['days']; readAt: number } | null>(null);

function loadRetentionRead(): { days: ServedRetention['days']; readAt: number } | null {
  if (typeof sessionStorage === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(RETENTION_READ_KEY);
    return raw ? parseRetentionRead(JSON.parse(raw)) : null;
  } catch (e) {
    console.warn(`[VERSION] the cached retention read is unreadable and ignored: ${String(e)}`);
    return null;
  }
}

function saveRetentionRead(read: { days: ServedRetention['days']; readAt: number }): void {
  if (typeof sessionStorage === 'undefined') return;
  try {
    sessionStorage.setItem(RETENTION_READ_KEY, JSON.stringify(read));
  } catch {
    /* quota / private mode */
  }
}

let lastCheck = $state<AppVersionCheckResult | null>(null);
let inflight: Promise<AppVersionCheckResult> | null = null;
/**
 * Whether the LAST refresh of this process ended on a live answer. It is what lets a reader that
 * only needs an answer ({@link RefreshOptions.reuseAnswer}) take the one already here instead of
 * asking again; it is cleared by nothing but a refresh that failed, because every event that could
 * have changed the answer (a return to the app, a reconnect) already forces a refresh of its own.
 */
let liveAnswered = false;
/** The checkpoint-skip mode of the last LIVE answer this process obtained; see {@link serverCheckpointSkipMode}. */
let liveCheckpointSkipMode: CheckpointSkipMode = 'off';
/** The call-answer mode of the last LIVE answer this process obtained; see {@link serverCallAnswerUnlockMode}. */
let liveCallAnswerUnlockMode: CallAnswerUnlockMode = 'off';
/**
 * The Mail switch of the last LIVE answer this process obtained (`null` before one), and the one the
 * device heard last (`mailModeHint`, read at import). {@link mailTabMode} reads the first, else the
 * second.
 */
let liveMailMode = $state<MailMode | null>(null);
let mailModeHint = $state<MailMode | null>(
  typeof window === 'undefined' ? null : readMailModeHint()
);
/** The push mode of the last LIVE answer this process obtained; see {@link serverPushMode}. */
let livePushMode = $state<PushMode>('full');

function loadCachedServerInfo(): ReturnType<typeof parseServerVersionInfo> {
  if (typeof sessionStorage === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(CACHED_SERVER_VERSION_KEY)?.trim();
    if (!raw) return null;
    return parseServerVersionInfo(JSON.parse(raw));
  } catch (e) {
    console.warn(`[VERSION] the cached server info is unreadable and ignored: ${String(e)}`);
    return null;
  }
}

function saveCachedServerInfo(info: NonNullable<ReturnType<typeof parseServerVersionInfo>>): void {
  if (typeof sessionStorage === 'undefined') return;
  try {
    // The WIRE shape, the one `loadCachedServerInfo` parses: see `serverVersionInfoToWire`.
    sessionStorage.setItem(
      CACHED_SERVER_VERSION_KEY,
      JSON.stringify(serverVersionInfoToWire(info))
    );
  } catch {
    /* quota / private mode */
  }
}

/** Applies cached server metadata so gates can show before the network round-trip. */
function hydrateFromCachedServerInfo(): void {
  const cached = loadCachedServerInfo();
  if (!cached) return;
  const result = buildAppVersionCheckResult(cached);
  if (!result.upToDate || result.belowMinVersion || result.maintenance.enabled) {
    lastCheck = result;
  }
}

/**
 * Whether this process's version check has SETTLED - answered, fallen back to the cached verdict, or
 * skipped offline with it. `lastCheck` cannot say so: it stays `null` after a check that settled on
 * a non-blocking verdict. A surface that must never flash in front of a below-minimum gate (the
 * announcement drawn from the device) waits for this fact, not for a clock.
 */
let verdictSettled = $state(false);

/** See {@link verdictSettled}. Reactive. */
export function isVersionVerdictSettled(): boolean {
  return verdictSettled;
}

/** Latest version check result, or null before the first run. */
export function getAppVersionCheck(): AppVersionCheckResult | null {
  return lastCheck;
}

/**
 * True when the server reports a newer build than this client, without the client being
 * below the enforced minimum. Purely informational since the app stores handle updates:
 * it feeds the discreet "About" block in the settings page, and nothing interrupts the
 * user over it. When the client IS below the minimum, {@link isBelowMinClientVersion}
 * owns the case and blocks instead.
 */
export function isAppUpdateAvailable(): boolean {
  return lastCheck !== null && !lastCheck.upToDate && !lastCheck.belowMinVersion;
}

/**
 * The server's kill switch for calls as the last `/api/version` answer gave it, `off` before any
 * answer. Reactive (it reads the `$state` above), so a call button hides on the refresh that
 * closes calls. Read through `utils/callsAvailability.ts`, which joins it to the build switches.
 */
export function serverCallsMode(): CallsMode {
  return lastCheck?.callsMode ?? 'off';
}

/**
 * The server's group calls switch as the last `/api/version` answer gave it, `off` before any
 * answer. Reactive like {@link serverCallsMode}. A group conversation shows a call control only when
 * this reads `mesh` AND {@link serverCallsMode} is not `off`: the server refuses a group `initiate`
 * otherwise (403 `GROUP_CALLS_DISABLED`), so the client hides what would be refused.
 */
export function serverGroupCallsMode(): GroupCallsMode {
  return lastCheck?.groupCallsMode ?? 'off';
}

/**
 * The server's kill switch for lives as the last `/api/version` answer gave it, `off` before any
 * answer. Reactive like {@link serverCallsMode}, so the live card and the composer's Live chip hide
 * on the refresh that closes lives. Read through `utils/livesAvailability.ts`, which joins it to
 * the build switch.
 */
export function serverLivesMode(): LivesMode {
  return lastCheck?.livesMode ?? 'off';
}

/**
 * The server's live-replays switch as the last `/api/version` answer gave it, `off` before any
 * answer. Reactive like {@link serverLivesMode}. A CLIENT THAT READS `off` NEVER ASKS FOR A REPLAY
 * (`withReplays` is not sent) and draws none: the switch is the server's, the question is the
 * client's (`live/replayAvailability.ts`).
 */
export function serverLiveReplaysMode(): LiveReplaysMode {
  return lastCheck?.liveReplaysMode ?? 'off';
}

/**
 * The server's Mail tab switch as the last `/api/version` answer gave it, `off` before any answer.
 * Reactive like {@link serverLivesMode}. A DISPLAY switch only: eligibility (an etu.emse.fr or
 * emse.fr address) is the caller's, and the web relay has its own server flag.
 */
export function serverMailMode(): MailMode {
  return lastCheck?.mailMode ?? 'off';
}

/**
 * The Mail switch the TAB and the mail screen go by: the last LIVE answer of this process, else the
 * one this device last heard live (a cold start with no network has no answer to wait for), else
 * `off`. Reactive. ONLY DISPLAY reads it - the new-mail watch and the iOS background-refresh flag
 * keep {@link serverMailMode} and {@link serverMailModeKnown}, which a hint never feeds. A hint the
 * live answer then contradicts is logged by {@link adoptLiveMailMode}.
 */
export function mailTabMode(): MailMode {
  return liveMailMode ?? mailModeHint ?? 'off';
}

/**
 * A live answer's Mail switch: this process's value, and the device's hint for the next start. A hint
 * that differed from what the server says is an ACCUSATION (the persisted fact was wrong), logged
 * at warn with both values so its rate can be measured against the cold starts.
 */
function adoptLiveMailMode(mode: MailMode): void {
  if (mailModeHint !== null && mailModeHint !== mode && liveMailMode === null) {
    console.warn(
      `[VERSION] the persisted mail mode was wrong: hint ${mailModeHint}, server says ${mode}`
    );
  }
  liveMailMode = mode;
  mailModeHint = mode;
  writeMailModeHint(mode);
}

/**
 * Whether {@link serverMailMode} is a READ fact (an `/api/version` answer arrived this session) rather
 * than its default. A decision that would undo something on `off` waits for this (mail lot 4: the
 * iOS background refresh flag is never cleared on a default).
 */
export function serverMailModeKnown(): boolean {
  return lastCheck !== null;
}

/**
 * The retention durations the server applies to new content, with WHEN they were read: the last LIVE
 * `/api/version` answer of this process (`live: true`), else the one this session read earlier
 * (`live: false` - the privacy page then shows "valeurs du <date>" rather than presenting it as
 * current). `null` before any answer this session and from a server older than the field. Read
 * through `retentionInForce` (`$lib/legal/retention`), which says when it has to show the defaults.
 */
export function serverRetention(): ServedRetention | null {
  if (liveRetention) return { ...liveRetention, live: true };
  const cached = loadRetentionRead();
  return cached ? { ...cached, live: false } : null;
}

/**
 * What this estate's MLS pushes tell Google and Apple (`push.mode`), as the LATEST LIVE `/api/version`
 * answer of THIS PROCESS gave it - `full` before one, and `full` again from the start of every
 * refresh until that refresh's live answer says otherwise. Read by the privacy policy, which
 * describes the wake only on a live `wake`: a cached `wake`, or an earlier answer kept through a
 * refresh that failed or ran offline, could outlive the switch being put back, and the policy must
 * never claim less than the estate sends (docs/wiki/protocols/content-free-push.md). While a refresh
 * runs the page therefore shows the full description - the one that never claims less.
 */
export function serverPushMode(): PushMode {
  return livePushMode;
}

/**
 * The server's checkpoint-skip switch (WP-CHECKPOINT-SKIP) as the last LIVE `/api/version` answer of
 * THIS PROCESS gave it, `off` before one - `off` is the durability every client has always had. Read
 * through `receiveSkipBudgetFromServer` (`mls-client/receiveCheckpointSkip.ts`), which
 * `setupMessageHandler.ts` hands the state persister, at EVERY drain end. A switch moved at
 * `/admin/platform` reaches a running session at its next version check, which only focus, coming
 * back online and visibility trigger - there is no periodic refresh.
 *
 * NEVER THE CACHED ANSWER, unlike {@link serverPresencePost}: a cached `on` would outlive an emergency
 * `off` for as long as the session cache does, and only a weakened durability depends on it.
 */
export function serverCheckpointSkipMode(): CheckpointSkipMode {
  return liveCheckpointSkipMode;
}

/**
 * The server's call-answer switch (owner decision of 2026-12-05) as the last LIVE `/api/version`
 * answer of THIS PROCESS gave it, `off` before one - `off` is the lock every client has always had.
 * The call-answer unlock reads {@link confirmCallAnswerUnlockLive} instead, which asks the server
 * at the moment of the decision, so a switch moved at `/admin/platform` applies to the next answer.
 *
 * NEVER THE CACHED ANSWER, like {@link serverCheckpointSkipMode}: a cached `on` would outlive an
 * emergency `off` for as long as the session cache does, and what it weakens is the app lock.
 */
export function serverCallAnswerUnlockMode(): CallAnswerUnlockMode {
  return liveCallAnswerUnlockMode;
}

/**
 * Where this device keeps the call-answer switch as it last HEARD it from a live answer - a HINT,
 * never an authority: it decides only whether a held answer is worth one live confirmation. A
 * device that never heard `on` asks nothing, so a switch that is off costs a cold start nothing.
 */
const CALL_ANSWER_UNLOCK_HINT_KEY = 'canari.callAnswerUnlock.hint';

/** A live answer's call-answer mode: this process's value, and the device's hint for the next start. */
function adoptLiveCallAnswerUnlockMode(mode: CallAnswerUnlockMode): void {
  liveCallAnswerUnlockMode = mode;
  try {
    localStorage.setItem(CALL_ANSWER_UNLOCK_HINT_KEY, mode);
  } catch (e) {
    console.warn(`[VERSION] the call-answer hint could not be stored: ${String(e)}`);
  }
}

/**
 * The call-answer switch as this device last heard it from a live answer (`off` when it never
 * heard one, or the storage is unreadable). Read with no network, by the call-answer unlock only.
 */
export function callAnswerUnlockHint(): CallAnswerUnlockMode {
  try {
    return localStorage.getItem(CALL_ANSWER_UNLOCK_HINT_KEY) === 'on' ? 'on' : 'off';
  } catch {
    return 'off';
  }
}

/**
 * The switch confirmed by ONE live `/api/version` answer made now (`fetchServerAppVersionOnce`,
 * never the retry ladder): the call-answer unlock asks it only when {@link callAnswerUnlockHint}
 * says `on`, so the wait is one bounded request in front of a call the person answered. No answer
 * is `off` (the lock, as before), said; an answer is adopted like any live one.
 */
export async function confirmCallAnswerUnlockLive(): Promise<CallAnswerUnlockMode> {
  const live = await fetchServerAppVersionOnce();
  if (!live) {
    console.warn('[VERSION] the call-answer switch could not be confirmed live - read as off');
    return 'off';
  }
  adoptLiveCallAnswerUnlockMode(live.callAnswerUnlockMode);
  return live.callAnswerUnlockMode;
}

/**
 * Whether this estate's gateway takes presence ids in a POST body, as the last `/api/version` answer
 * said - or `null` when no server has ever answered this session, which is "not known", never "no".
 * Read by `presenceStore.ts`, which asks nothing until it is known rather than guessing a route.
 *
 * THE CACHED ANSWER COUNTS. {@link lastCheck} is adopted from the cache only for a BLOCKING verdict
 * (offline, or a probe that failed its whole ladder), so a healthy cache plus one failed probe leaves
 * it `null` - and presence would go dark until the next focus. The cache is the same server's answer,
 * stored by this module, so it is read here whenever no live answer is held.
 */
export function serverPresencePost(): boolean | null {
  if (lastCheck && lastCheck.serverVersion !== null) return lastCheck.presencePost;
  return loadCachedServerInfo()?.presencePost ?? null;
}

/**
 * Whether this estate serves the background publish queue, as the last `/api/version` answer said -
 * or `null` when no server has ever answered, which is "not known", never "no". Read by
 * `publishQueue.svelte.ts`, which sends nothing until it is `true`. The cached answer counts, for
 * the reason {@link serverPresencePost} gives.
 */
export function serverPublishQueue(): boolean | null {
  if (lastCheck && lastCheck.serverVersion !== null) return lastCheck.publishQueue;
  return loadCachedServerInfo()?.publishQueue ?? null;
}

/**
 * Whether this estate serves the QUEUED EDIT and COMMENT routes (`queuedWrites`): a comment under a
 * client id, the withdrawal of a queued comment, the withdrawal of a queued edit. Read by
 * `publishQueue.svelte.ts`, which sends an edit or a comment of the queue only once it is `true`;
 * `null` is "not known", never "no" ({@link serverPublishQueue}).
 */
export function serverQueuedWrites(): boolean | null {
  if (lastCheck && lastCheck.serverVersion !== null) return lastCheck.queuedWrites;
  return loadCachedServerInfo()?.queuedWrites ?? null;
}

/**
 * Whether this estate builds forms as drafts (`formDrafts`), as the last `/api/version` answer said -
 * or `null` when no server has ever answered. The form editors use drafts only when it is `true`,
 * and save as before otherwise (docs/wiki/legacy-compatibility.md, "a form editor newer than its
 * server"). The cached answer counts, for the reason {@link serverPresencePost} gives.
 */
export function serverFormDrafts(): boolean | null {
  if (lastCheck && lastCheck.serverVersion !== null) return lastCheck.formDrafts;
  return loadCachedServerInfo()?.formDrafts ?? null;
}

/**
 * Whether this estate stores each priced grid's own "Obligatoire" switch (`gridRequiredSwitch`), as
 * the last `/api/version` answer said - or `null` when no server has ever answered. Read through
 * `gridRequiredSwitchOn` (`forms/gridRequiredGate.ts`): only `true` draws the switch and drops the
 * order rule (docs/wiki/legacy-compatibility.md, "a form editor or fill page newer than its server's
 * priced grids"). The cached answer counts, for the reason {@link serverPresencePost} gives.
 */
export function serverGridRequiredSwitch(): boolean | null {
  if (lastCheck && lastCheck.serverVersion !== null) return lastCheck.gridRequiredSwitch;
  return loadCachedServerInfo()?.gridRequiredSwitch ?? null;
}

/**
 * Whether this estate serves the ranked lists (`rankedFeeds`: Pour toi and the ranked CanaReels
 * viewer), as the last `/api/version` answer said - or `null` when no server has ever answered. Read
 * by `listPosts` (`posts/api.ts`, `rankedFeedsKnown`, which waits for the answer while it is `null`): only `true` asks them (docs/wiki/legacy-compatibility.md,
 * "a feed client newer than its server"). The cached answer counts, for the reason
 * {@link serverPresencePost} gives.
 */
export function serverRankedFeeds(): boolean | null {
  if (lastCheck && lastCheck.serverVersion !== null) return lastCheck.rankedFeeds;
  return loadCachedServerInfo()?.rankedFeeds ?? null;
}

/**
 * Whether this estate lets a respondent change their own answer (`formAnswerEdit`), as the last
 * `/api/version` answer said - or `null` when no server has ever answered. The form editors show the
 * switch, and the fill page asks for the caller's changeable answers, only when it is `true`: an
 * older server answers those routes `404` and strips the switch (docs/wiki/legacy-compatibility.md,
 * "an answer editor newer than its server"). The cached answer counts, for the reason
 * {@link serverPresencePost} gives.
 */
export function serverFormAnswerEdit(): boolean | null {
  if (lastCheck && lastCheck.serverVersion !== null) return lastCheck.formAnswerEdit;
  return loadCachedServerInfo()?.formAnswerEdit ?? null;
}

/**
 * Whether this estate stores an institution event's reach (`eventReach`), as the last
 * `/api/version` answer said - or `null` when no server has ever answered. The event form offers
 * the reach only when it is `true` (docs/wiki/legacy-compatibility.md, "an event form newer than
 * its server"). The cached answer counts, for the reason {@link serverPresencePost} gives.
 */
export function serverEventReach(): boolean | null {
  if (lastCheck && lastCheck.serverVersion !== null) return lastCheck.eventReach;
  return loadCachedServerInfo()?.eventReach ?? null;
}

/**
 * Whether this estate keeps a limited form's waiting list (`formWaitlist`), as the last
 * `/api/version` answer said - or `null` when no server has ever answered. The form editors draw the
 * switch only when it is `true`: an older server strips it from a save (docs/wiki/
 * legacy-compatibility.md, "a form editor newer than its server's waiting list"). The cached answer
 * counts, for the reason {@link serverPresencePost} gives.
 */
export function serverFormWaitlist(): boolean | null {
  if (lastCheck && lastCheck.serverVersion !== null) return lastCheck.formWaitlist;
  return loadCachedServerInfo()?.formWaitlist ?? null;
}

/** True when the client is below the server-enforced minimum version. */
export function isBelowMinClientVersion(): boolean {
  return lastCheck?.belowMinVersion === true;
}

/** True when maintenance mode blocks the current user (non-global-admin). */
export function isMaintenanceBlockingCurrentUser(isGlobalAdmin: boolean): boolean {
  if (!lastCheck) return false;
  return isMaintenanceBlockingUser(lastCheck.maintenance, isGlobalAdmin);
}

/** Blocks MLS unlock (PIN/biometric) when min version or maintenance applies. */
export function shouldBlockSessionUnlock(isGlobalAdmin: boolean): boolean {
  if (isBelowMinClientVersion()) return true;
  return isMaintenanceBlockingCurrentUser(isGlobalAdmin);
}

/** What a caller of {@link refreshAppVersionCheck} may ask for. */
export interface RefreshOptions {
  /**
   * Settle with the live answer this process already holds instead of asking again. For a READER
   * that needs a verdict (a login page booting, an unlock) and not a new fact: the events that
   * can change the answer (return to the app, reconnect, an admin's save) force their own refresh,
   * so a reader never needs to ask on their behalf. Falls through to a request when no live answer
   * is held (none yet, or the last refresh failed). Never a clock: nothing here ages.
   */
  reuseAnswer?: boolean;
}

/**
 * Calls `GET /api/version` and updates {@link getAppVersionCheck}.
 * Dedupes concurrent calls; retries on failure; uses cached metadata for instant UI.
 */
export async function refreshAppVersionCheck(
  opts: RefreshOptions = {}
): Promise<AppVersionCheckResult> {
  if (inflight) return inflight;
  if (opts.reuseAnswer && liveAnswered && lastCheck) {
    Log.d('VERSION', 'a live answer is held - reused, no request');
    return lastCheck;
  }
  // Only THIS refresh's live answer may say `wake` (see serverPushMode): a failure or an offline
  // start below leaves `full`, never the value of an earlier answer.
  livePushMode = 'full';
  // Same for the call-answer switch: a refresh that fails must not leave an earlier `on` readable.
  liveCallAnswerUnlockMode = 'off';

  // With no network the probe cannot answer, and its retry ladder (3 x 8 s timeouts plus backoff)
  // would sit in front of the unlock for ~26 s before falling back to exactly the cached verdict
  // returned here. The verdict is unchanged - only the wait is dropped.
  if (connectivity.isOffline) {
    // The resets above dropped this process's live modes to their defaults, so no live answer is
    // held any more: a reader asking to reuse one must not be handed those defaults as an answer.
    liveAnswered = false;
    const cached = buildAppVersionCheckResult(loadCachedServerInfo());
    if (!cached.upToDate || cached.belowMinVersion || cached.maintenance.enabled) {
      lastCheck = cached;
    }
    verdictSettled = true;
    return lastCheck ?? cached;
  }

  firstAttempt = new Promise<void>((resolve) => {
    settleFirstAttempt = resolve;
  });
  inflight = (async () => {
    try {
      const live = await fetchServerAppVersionReliable(fetch, () => settleFirstAttempt?.());
      const serverInfo = live ?? loadCachedServerInfo();

      if (live) {
        saveCachedServerInfo(live);
        liveCheckpointSkipMode = live.checkpointSkipMode;
        adoptLiveCallAnswerUnlockMode(live.callAnswerUnlockMode);
        livePushMode = live.pushMode;
        adoptLiveMailMode(live.mailMode);
        if (live.retention) {
          liveRetention = { days: live.retention, readAt: Date.now() };
          saveRetentionRead(liveRetention);
        }
      }

      liveAnswered = live !== null;
      lastCheck = buildAppVersionCheckResult(serverInfo);
      return lastCheck;
    } catch (e) {
      // A fallback is a signal: reaching this means /api/version stayed unreachable through the
      // whole retry ladder, and the verdict below is a cached one, not a measured one.
      console.warn(
        `[VERSION] /api/version unreachable, falling back to cached metadata: ${String(e)}`
      );
      liveAnswered = false;
      const fallback = buildAppVersionCheckResult(loadCachedServerInfo());
      if (!fallback.upToDate || fallback.belowMinVersion || fallback.maintenance.enabled) {
        lastCheck = fallback;
      }
      return lastCheck ?? fallback;
    } finally {
      inflight = null;
      verdictSettled = true;
      settleFirstAttempt?.();
    }
  })();

  return inflight;
}

/** Settles when the in-flight check's FIRST attempt did (see {@link awaitVersionFirstAttempt}). */
let firstAttempt: Promise<void> | null = null;
let settleFirstAttempt: (() => void) | null = null;

/**
 * Waits for the version check's FIRST attempt, never its whole retry ladder (3 x 8 s plus backoff,
 * ~26 s with the server unanswered, a captive portal for one). Resolves at once when the verdict is
 * already settled; otherwise starts the check if none is in flight and resolves when its first
 * attempt settled, answer or not. A reader that finds {@link serverLiveReplaysMode} still `off`
 * after this reads WITHOUT replays: decided from the state of the attempt, never from a timer.
 */
export async function awaitVersionFirstAttempt(): Promise<void> {
  if (verdictSettled) return;
  if (!inflight) void refreshAppVersionCheck();
  await (firstAttempt ?? Promise.resolve());
}

/**
 * THE CACHED VERDICT IS ADOPTED AT IMPORT; THE PROBE IS NOT FIRED HERE.
 *
 * Hydration is synchronous, touches only `localStorage` and is what lets a blocking verdict be
 * known before anything has rendered - so it stays, and every reader that says "the store hydrates
 * at import" is still right.
 *
 * **THE REFRESH USED TO FIRE HERE TOO, AND IT WAS A SECOND `GET /api/version` PER BOOT.** The root
 * layout already calls `refreshAppVersionCheck()` on mount, next to the `focus`, `online` and
 * `visibilitychange` listeners that refresh it afterwards - one place, readable, and the only one a
 * reader would look for. `inflight` dedupes CONCURRENT calls and nothing more, so the two requests
 * collided only when the second happened to be raised before the first answered; on production on
 * 2026-09-16 it did not, and the boot carried both. **The fix is to have one caller, not a window
 * in which two are tolerated** - a time-based guard here would be a clock deciding idempotence,
 * which is the one thing it must never decide.
 *
 * Nothing is delayed by this. The root layout's `onMount` is the same tick's worth of work away,
 * the verdict that gates the unlock is read from the hydrated cache long before either lands, and
 * `PlatformGateOverlay` raises itself from this same store whenever a later answer blocks.
 */
if (typeof window !== 'undefined') {
  hydrateFromCachedServerInfo();
}
