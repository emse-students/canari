import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PUSH_WAKE_DECLARED } from '$lib/features';

/**
 * A REGISTRATION THAT SAYS `wake: true` IS A PROMISE THE NATIVE CODE KEEPS - and nothing compiles
 * the two together. The server sends a content-free wake-up push to a device ONLY when its
 * registration declared it (`push_token.wakeVersion`); a binary that declared it without a handler
 * would receive frames carrying nothing it could draw. So for every platform `PUSH_WAKE_DECLARED`
 * declares, its native receivers must branch on the wake type and fetch the one route that answers it
 * (docs/wiki/backlog.d/push-payloads-content-free-push.md). Read as TEXT: Kotlin,
 * Swift and Objective-C++ are compiled only by their own toolchains.
 */
const tauri = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'src-tauri');
const read = (path: string) => readFileSync(join(tauri, path), 'utf8');

const ANDROID = 'gen/android/app/src/main/java/fr/emse/canari/CanariFirebaseMessagingService.kt';
const ANDROID_ANSWER = 'gen/android/app/src/main/java/fr/emse/canari/push/WakeAnswer.kt';
const NSE = 'gen/apple/canari_NSE/NotificationService.swift';
const IOS_APP = 'gen/apple/Sources/canari/canari_push.mm';

/** The keys of `WakeAnswer.ROUTES`, the one table of envelope types. */
function routeTypes(answer: string): string[] {
  const start = answer.indexOf('val ROUTES: Map<String, Route> = mapOf(');
  const table = answer.slice(start, answer.indexOf('\n    )', start));
  return [...table.matchAll(/"([a-z_]+)" to Route/g)].map((m) => m[1]);
}

/** The text of `MainActivity.WakeSessionBridge`. */
function bridgeText(main: string): string {
  const at = main.indexOf('private inner class WakeSessionBridge');
  return main.slice(at, at + 7000);
}

describe('the wake-up push the registration promises', () => {
  it('a plain resume settles no held envelope: only the proven session does, and its line follows (#4963)', () => {
    const worker = read('gen/android/app/src/main/java/fr/emse/canari/HeldFrameWorker.kt');
    const main = read('gen/android/app/src/main/java/fr/emse/canari/MainActivity.kt');
    const takeover = worker.slice(
      worker.indexOf('fun takenOverByApp('),
      worker.indexOf('fun sessionProven(')
    );
    // The resume cancels the jobs and settles NOTHING: an offline open or a PIN gate keeps the wake.
    expect(takeover).not.toContain('settle(');
    expect(takeover).not.toContain('clearedBySyncedSession');
    // The "could not be loaded" line goes only while no envelope wake is held.
    expect(takeover).toContain('HeldFrames.visibleEnvelopeWakesHeld(held)');
    expect(takeover).toContain('retireWakeLine(context)');
    // The proof path clears the visible envelopes and is reachable only through the bridge's accepted proof.
    const proven = worker.slice(worker.indexOf('fun sessionProven('));
    expect(proven.slice(0, 1400)).toContain('HeldFrames.clearedBySyncedSession(held, beforeSeq)');
    // A silent admission never keeps the line up.
    expect(proven.slice(0, 1400)).toContain('visibleEnvelopeWakesHeld(readStore(context))');
    // The hold sequence: stamped at every hold, recorded at begin(), compared at the proof.
    expect(worker).toContain('frame.copy(seq = nextHoldSeq(context))');
    expect(bridgeText(main)).toContain('HeldFrameWorker.holdSeq(appContext)');
    expect(bridgeText(main)).toContain('HeldFrameWorker.sessionProven(appContext, beforeSeq)');
    const bridge = main.slice(main.indexOf('private inner class WakeSessionBridge'));
    expect(bridge.slice(0, 7000)).toMatch(
      /HeldFrames\.sessionProven\(begun, foregroundSession\.get\(\), isInForeground, unlocked\)/
    );
    expect(bridge.slice(0, 7000)).toContain('HeldFrameWorker.sessionProven(appContext, beforeSeq)');
    expect(main.match(/HeldFrameWorker\.sessionProven\(/g)?.length).toBe(1);
    expect(main).toContain('foregroundSession.incrementAndGet()');
  });

  it('is declared at version 3 on both platforms (the envelope wake since WP-W5, the reaction notice since 2026-12-30)', () => {
    expect(PUSH_WAKE_DECLARED).toEqual({ android: 3, ios: 3 });
  });

  it('version 3 is kept: both natives draw a decrypted reaction as a reaction, and never cache it', () => {
    const android = read(ANDROID);
    const presented = android.slice(android.indexOf('private fun presentReactionFrame('));
    const body = presented.slice(0, presented.indexOf('private fun presentFrame('));
    expect(android).toContain('decrypted?.type == "reaction"');
    expect(body).toContain('showReactionNotification(');
    expect(body).not.toContain('writeFcmCache');
    const nse = read(NSE);
    const branch = nse.slice(nse.indexOf('decrypted?.type == "reaction"'));
    expect(nse).toContain('decrypted?.type == "reaction"');
    expect(branch.slice(0, 2500)).toContain('applyReactionContent(');
    expect(branch.slice(0, 2500)).not.toContain('writeFcmCache');
    // THE BANNER HAS A NAME: a reaction fetched through a wake has no alert title, so the iOS branch
    // reads the fetched `senderName` (Android's fallbackName twin), and the argument is asserted.
    const applied = nse.slice(nse.indexOf('private func applyReactionContent('));
    expect(applied.slice(0, 2600)).toContain('Self.nonEmpty(Self.string(userInfo["senderName"]))');
    expect(applied.slice(0, 2600)).toContain('?? serverTitle ?? fetchedName ?? ""');
    // The undecryptable plain line is stamped with the frame's server time, never 0.
    expect(body).toContain('frame.pushServerAt');
  });

  it('a reactionNotice hint draws a reaction only for a frame that decrypts as one (no fake line, no text past Messages-off)', () => {
    const android = read(ANDROID);
    expect(android).toContain(
      'outcome !is PushDecrypt.NothingToRender && outcome !is PushDecrypt.Yielded'
    );
    expect(android).toContain(
      'if (failedToDecrypt) return presentReactionFrame(data, silent, outcome, null)'
    );
    expect(android).toContain('reactionNotice hint on a frame that is not a reaction');
    const fn = android.slice(android.indexOf('private fun presentReactionFrame('));
    const once = fn.slice(0, fn.indexOf('private fun presentFrame('));
    expect(once.match(/loadPushContext\(this\)/g)?.length).toBe(1);
    const nse = read(NSE);
    expect(nse).toContain('let other = decrypted, other.type != "reaction"');
    expect(nse).toContain(
      'reactionNotice hint on a frame that is not a reaction - delivered blank'
    );
  });

  it('the native outbox drains carry the reaction hint to POST /mls/push/send (no reaction rings nobody from the background)', () => {
    const android = read(ANDROID);
    expect(android).toContain('notifyUserId = o.optString("notifyUserId")');
    expect(android).toContain('e.notifyUserId?.let { put("notifyUserId", it) }');
    expect(android).toContain('notifyUserId?.let { put("notifyUserId", it) }');
    expect(android).toContain('entry.durable, entry.notifyUserId)');
    const ios = read(IOS_APP);
    expect(ios).toContain('payload[@"notifyUserId"] = notifyUserId;');
    expect(ios).toContain('CanariOutboxNotifyUserId(entry)');
  });

  it('the iOS extension takes an envelope: one id of two, its own answer status, only alert kinds (WP-W5)', () => {
    const nse = read(NSE);
    // Exactly one of the two ids, the id parameter of its source, `silent` for a queued row only.
    expect(nse).toContain('Self.string(userInfo["envelopeId"])');
    expect(nse).toContain('if !queued.isEmpty, envelope.isEmpty { return .queued(queued) }');
    expect(nse).toContain('if !envelope.isEmpty, queued.isEmpty { return .envelope(envelope) }');
    expect(nse).toContain('case .envelope: return "envelopeId"');
    expect(nse).toContain('if case .queued = ref { urlStr += "&silent=');
    // Each source refuses the other's answer status.
    expect(nse).toContain('if case .envelope = ref { expected = "push" }');
    expect(nse).toContain('guard answer == expected else {');
    // The kinds an envelope may bring are the alert kinds of sendPushToUser: anything else would fall
    // into the MLS decrypt ladder at `dispatch`'s default branch.
    expect(nse).toContain('["social", "form_reminder", "channel"]');
    expect(nse).toContain('return .failed("push-type-not-allowed")');
    // The presentation goes on the content BEFORE the handlers run, and the post's earlier
    // notification is replaced before the new one is handed over.
    const pushed = nse.slice(nse.indexOf('case .push(let fields, let presentation):'));
    const apply = pushed.indexOf('applyWakePresentation(presentation, content: content)');
    expect(apply).toBeGreaterThan(0);
    expect(apply).toBeLessThan(
      pushed.indexOf('dispatch(type: type, userInfo: merged, content: content)')
    );
    expect(pushed.indexOf('removeSupersededPostDeliveries(fields: fields)')).toBeLessThan(
      pushed.indexOf('dispatch(type: type, userInfo: merged, content: content)')
    );
    // The thread, the sound and the level the full push's `aps` decided are the ones applied.
    const presentation = nse.slice(nse.indexOf('private func applyWakePresentation('));
    for (const key of ['title', 'body', 'threadId', 'sound', 'interruptionLevel']) {
      expect(presentation.slice(0, 2600)).toContain(`presentation["${key}"]`);
    }
    // A failed envelope is quiet and claims no queue row; a failed queued row keeps its claim.
    const failed = nse.slice(nse.indexOf('case .failed(let stage):'));
    const envelopeFailure = failed.slice(failed.indexOf('case .envelope:'));
    expect(envelopeFailure.slice(0, 700)).toContain('content.sound = nil');
    expect(envelopeFailure.slice(0, 700)).toContain('content.interruptionLevel = .passive');
    expect(failed.slice(0, failed.indexOf('case .envelope:'))).toContain(
      'noteWakeNoticeAnnouncement(queuedMessageId: queuedMessageId)'
    );
    // The first-unlock cause is told apart from a missing file, in letters only.
    expect(nse).toContain('noteCause("wake-\\(Self.pushContextCause())")');
    expect(nse).toContain('"push-context-unreadable"');
  });

  it('the iOS app takes a silent envelope through the same allowlist, one id of two', () => {
    const app = read(IOS_APP);
    const helper = app.slice(
      app.indexOf('static void CanariHandleWakeBackgroundFrame(NSDictionary *data, void (^done)')
    );
    expect(helper).toContain('data[@"envelopeId"]');
    expect(helper).toContain('isEnvelope ? @"envelopeId" : @"messageId"');
    expect(helper).toContain(
      'isEnvelope ? @"" : [NSString stringWithFormat:@"&silent=%@", silent]'
    );
    expect(helper).toContain('isEnvelope ? @"push" : @"frame"');
    // The envelope's kinds are listed, and the fetched map still meets CanariHandleBackgroundFrame.
    expect(helper).toContain('@"channel_read", @"welcome_request_pending", @"social"');
    expect(helper).toContain('CanariHandleBackgroundFrame(fields, done);');
  });

  it('the Android service branches on it before anything else and fetches the wake route', () => {
    const service = read(ANDROID);
    expect(read(ANDROID_ANSWER)).toContain('const val WAKE_TYPE = "wake"');
    const received = service.slice(service.indexOf('override fun onMessageReceived('));
    // The wake branch comes before the dispatcher, which every other type goes through.
    expect(received.indexOf('WakeAnswer.WAKE_TYPE')).toBeGreaterThan(0);
    expect(received.indexOf('WakeAnswer.WAKE_TYPE')).toBeLessThan(
      received.indexOf('dispatchPush(data)')
    );
    expect(service).toContain('/api/mls/push/wake');
    // A fetched frame goes through the same dispatcher, never a second handler.
    expect(service).toContain('dispatchPush(outcome.fields)');
  });

  it('the Android fetch runs OFF the MLS lane, and every push reaches the lane in arrival order', () => {
    const service = read(ANDROID);
    const wake = service.slice(
      service.indexOf('private fun onWakePush('),
      service.indexOf('private fun onWakeFetched(')
    );
    // The round trip is on the fetch pool; the lane only ever sees the released, ordered action.
    expect(wake).toContain('WAKE_FETCH_POOL.execute');
    expect(wake).toContain('val ticket = WAKE_ORDER.arrive(');
    expect(wake).toContain('fetchWakeFrameWithinDeadline(ref, silent, remainingMs, replay)');
    // The ticket is settled on every path, the unschedulable fetch included.
    expect(wake).toMatch(/finally \{\s*settle\(outcome\)/);
    expect(wake).toMatch(/catch \(e: RejectedExecutionException\) \{[\s\S]*settle\(/);
    // EVERY push bound for the lane takes its turn in the same order (a full push included).
    const runner = service.slice(service.indexOf('private fun runSerializedWithWakeLock('));
    expect(runner.slice(0, 2500)).toContain('WAKE_ORDER.inOrder {');
    expect(service.match(/MLS_PUSH_LANE\.execute/g)).toHaveLength(1);
    // A failure for a mentions-only conversation is posted silently, under one id for all of them.
    expect(service).toContain('.setSilent(mentionsOnly || callHoldsSound())');
    expect(service).toContain('val notifId = WAKE_UNAVAILABLE_NOTIF_ID');
  });

  it('only the re-queue of the SAME frame bypasses the order; new lane work takes a ticket (F3)', () => {
    const service = read(ANDROID);
    const runner = service.slice(
      service.indexOf('private fun runSerializedWithWakeLock('),
      service.indexOf('private fun executeOnLane(')
    );
    // The one bypass needs BOTH: the same-frame flag and the lane's own thread.
    expect(runner).toMatch(
      /if \(requeueOfThisFrame && Thread\.currentThread\(\) === mlsLaneThread\)/
    );
    expect(runner).toContain('WAKE_ORDER.inOrder {');
    // The two same-frame re-queues say so; the key-group join a banner spawns does not.
    expect(service.match(/requeueOfThisFrame = true/g)).toHaveLength(2);
    expect(service).toMatch(
      /runSerializedWithWakeLock\("fcm_decrypt", requeueOfThisFrame = true\)/
    );
    expect(service).toMatch(
      /runSerializedWithWakeLock\("fcm_channel", requeueOfThisFrame = true\)/
    );
    expect(service).toMatch(/runSerializedWithWakeLock\("key_group_join", 90_000L\) \{/);
  });

  it('a Welcome is counted on its way to the lane, at release, before the batch hands anything over (F2)', () => {
    const service = read(ANDROID);
    // Counted by the hook, not at arrival.
    expect(service).toMatch(
      /"welcome_join", 90_000L,\s*onLane = \{ WELCOMES_ON_LANE\.merge\(groupId, 1, Int::plus\) \}/
    );
    expect(service).not.toMatch(
      /WELCOMES_ON_LANE\.merge\(groupId, 1, Int::plus\)\s*runSerializedWithWakeLock\("welcome_join"/
    );
    const lane = service.slice(service.indexOf('private fun executeOnLane('));
    const body = lane.slice(0, lane.indexOf('\n    }\n'));
    // The count, then the hand-off through the batch, then the executor.
    expect(body.indexOf('onLane()')).toBeLessThan(body.indexOf('WAKE_ORDER.handOff {'));
    expect(body.indexOf('WAKE_ORDER.handOff {')).toBeLessThan(
      body.indexOf('MLS_PUSH_LANE.execute {')
    );
    // A wake lock that cannot be taken never skips the block whose finally releases the count.
    expect(body).toMatch(
      /var wl: PowerManager\.WakeLock\? = null\s*try \{\s*\/\/[\s\S]*?wl\.acquire\(timeoutMs\)\s*\} catch/
    );
  });

  it('version 2: the Android wake handles `envelopeId`, fetches it and dispatches the answer (WP-W4)', () => {
    const service = read(ANDROID);
    const answer = read(ANDROID_ANSWER);
    const wake = service.slice(
      service.indexOf('private fun onWakePush('),
      service.indexOf('private fun arriveWake(')
    );
    // The identity comes from the one pure reader, which refuses a wake naming no id or both.
    expect(wake).toContain('WakeAnswer.refOf(data)');
    // An envelope wake is fetched in front too (the fetched type decides: a post acts in front).
    expect(wake).toContain('if (MainActivity.isInForeground && !envelope)');
    // The visible-wake device counts (G6) are bumped for queued rows only.
    expect(wake).toContain('if (!envelope) countWake(silent, WakeReport.Event.RECEIVED)');
    // The request names the id parameter of its source; the answer is classified under it.
    expect(answer).toContain('QUEUED("frame", "messageId", "queued")');
    expect(answer).toContain('ENVELOPE("push", "envelopeId", "envelope")');
    expect(service).toContain('WakeAnswer.query(ref, ctx.userId, ctx.deviceId, silent)');
    expect(service).toContain('fields, ref.source)');
    // The fetched envelope goes through the same dispatcher a full push takes (dispatchEnvelope wraps dispatchPush), never a second handler.
    const fetched = service.slice(
      service.indexOf('private fun onWakeFetched('),
      service.indexOf('private fun countWake(')
    );
    expect(fetched).toMatch(
      /if \(envelope\) \{[\s\S]*?dispatchEnvelope\(wakeId, ref\.id, outcome\.fields\)[\s\S]*?return\s*\}/
    );
    // The account that owned the wake at arrival is the one asked at dispatch.
    expect(fetched).toContain(
      'WakeAnswer.sameAccount(arrivedFor, MlsContextLoader.loadUserId(this))'
    );
    // A failed envelope is never counted into the device report either.
    expect(fetched).toContain('if (!envelope) countWake(silent, if (outcome.held)');
    // A held envelope is replayed through the same dispatcher, in its turn.
    expect(service).toMatch(/is HeldFrames\.WakeStep\.Dispatch -> \{[\s\S]*?dispatchEnvelope\(/);
  });

  /**
   * THE WIRING OF THE KEPT ADMISSION, pinned as the service writes it: the JVM tests drive the pure
   * decisions, these pins say the service asks them. Deleting the claim, its release, the busy-lock or
   * prepare keep, or the throw's count must fail here.
   */
  it('the service claims, releases, keeps and counts a background admission as AdmissionHold decides', () => {
    const service = read(ANDROID);
    const router = service.slice(service.indexOf('private fun routePush('));
    const welcome = router.slice(
      router.indexOf('if (msgType == "welcome_request_pending")'),
      router.indexOf('if (data["isWelcome"] == "true")')
    );
    // The claim is taken before the run is queued, and released in the run's own finally and on a refused lane.
    expect(welcome).toContain('!ADMISSIONS_IN_FLIGHT.claim(envelopeId)');
    expect(welcome).toMatch(
      /finally \{\s*if \(envelopeId != null\) releaseAdmission\(envelopeId\)/
    );
    expect(welcome).toContain(
      'onRefused = { if (envelopeId != null) releaseAdmission(envelopeId) }'
    );
    expect(service).toMatch(/catch \(e: RejectedExecutionException\) \{[\s\S]*?onRefused\(\)/);
    expect(service).toContain('if (ADMISSIONS_IN_FLIGHT.release(envelopeId))');
    expect(service).toContain('rearriveHeldWakes(AdmissionHold.EXTRA_PASS_SOURCE)');
    // A pass notes the copy it skipped, atomically with the check - and an EXTRA pass never notes (the proof
    // that extra passes terminate, AdmissionHold.EXTRA_PASS_SOURCE).
    expect(service).toContain(
      'skipAtArrival(held, HeldFrameWorker.processRun(), ADMISSIONS_IN_FLIGHT, noteSkips)'
    );
    expect(service).toContain('noteSkips = source != AdmissionHold.EXTRA_PASS_SOURCE');
    // Every keep is asked of AdmissionHold at the place the refusal is decided.
    const admit = service.slice(
      service.indexOf('private fun admitWelcomeRequest('),
      service.indexOf('private class AddLockHold')
    );
    expect(admit).toContain('AdmissionHold.afterPreLockRefusal(known, ctx.userId)');
    expect(admit).toContain('AdmissionHold.afterLockStep(step, ctx.userId)');
    expect(admit).toContain('AdmissionHold.afterKeyPackageFetch(fetched, ctx.userId)');
    expect(admit).toContain('AdmissionHold.afterStateLockBusy(ctx.userId)');
    expect(admit).toContain('AdmissionHold.afterPrepareRefusal(reason, ctx.userId)');
    // A throw is counted on the copy, and the run's start line is printed after the claim, once per run.
    const wrapper = service.slice(
      service.indexOf('private fun processWelcomeRequestBackground('),
      service.indexOf('private fun holdAfterThrow(')
    );
    expect(wrapper).toContain('processWelcomeRequestBackground: run start group=');
    expect(wrapper).toMatch(/catch \(e: Throwable\) \{[\s\S]*?holdAfterThrow\(/);
    expect(service).toContain('AdmissionHold.failures(it)');
  });

  it('an envelope is dispatched at most once by its id, and its failure line is decided at failure time (#4963)', () => {
    const service = read(ANDROID);
    const run = service.slice(
      service.indexOf('private fun dispatchEnvelope('),
      service.indexOf('private fun claimEnvelopeDraw(')
    );
    // The router is handed the map; the id is NEVER recorded here (dispatchPush only queues the work).
    expect(run).not.toContain('markDrawn');
    expect(run).not.toContain('claimDraw');
    // A ledgered push (a post, a form reminder, a salon message) carries its envelope id to the branch.
    expect(run).toContain('WakeAnswer.carriesEnvelopeId(fields["type"])');
    // A welcome request is handed to the lane, which ENDS its wake: settled when done, kept when it
    // could not run (a warm process, a server never reached) - never settled by the dispatch.
    expect(run).toContain('EnvelopeRun.HANDED_TO_LANE');
    expect(service).toContain('is AdmissionHold.End.Hold -> holdAdmission(');
    expect(service).toContain(
      'AdmissionHold.End.Done -> envelopeId?.let { supersedeHeldWake(it) }'
    );
    // The branch that DRAWS claims it first and records it where the draw ENDS, given back on a failure.
    const router = service.slice(service.indexOf('private fun routePush('));
    // The claim is taken INSIDE the work's own thread or lane task (one that never starts leaves
    // none) and settled in a `finally`: recorded when the work ENDED, given back when it threw.
    const social = router.slice(
      router.indexOf('if (msgType == "social" || msgType == "form_reminder")')
    );
    const socialBlock = social.slice(social.indexOf('runWithWakeLock("fcm_social")'), 6000);
    expect(
      socialBlock.indexOf('if (!claimEnvelopeDraw(data)) return@runWithWakeLock')
    ).toBeGreaterThan(0);
    expect(socialBlock).toMatch(
      /ended = true\s*\} finally \{[^}]*settleEnvelopeDraw\(data, ended\)/
    );
    // Permission off is a FINAL decision (said, recorded); a throw is not (the claim is given back).
    expect(socialBlock).toContain('areNotificationsEnabled()');
    // A reaction is ledgered like the rest of `social`.
    const reaction = router.slice(router.indexOf('if (isReaction) {'));
    expect(reaction.slice(0, 1200)).toContain('claimEnvelopeDraw(data)');
    expect(reaction.slice(0, 1200)).toMatch(/settleEnvelopeDraw\(data, ended\)/);
    const channel = router.slice(router.indexOf('if (msgType == "channel") {'));
    const channelBlock = channel.slice(0, 2500);
    // Nothing is claimed BEFORE the lane task (a claim ahead of a block that never starts leaks).
    expect(
      channelBlock.slice(0, channelBlock.indexOf('runSerializedWithWakeLock("fcm_channel")'))
    ).not.toContain('claimEnvelopeDraw');
    expect(channelBlock.indexOf('runSerializedWithWakeLock("fcm_channel")')).toBeLessThan(
      channelBlock.indexOf('if (!claimEnvelopeDraw(data)) return@runSerializedWithWakeLock')
    );
    expect(channelBlock).toMatch(
      /end = handleChannelMessage\(data\)\s*\} finally \{\s*settleChannelEnd\(data, end\)/
    );
    // ONE settlement on every exit: no side set of re-queued ids; the re-queue hands the claim on only
    // when the lane took it, and a refused submit gives it back.
    expect(service).not.toContain('REQUEUED_ENVELOPES');
    const requeue = service.slice(service.indexOf('OWNERSHIP OF THE CLAIM MOVES'));
    expect(requeue.slice(0, 1600)).toContain('return ChannelEnd.NOT_ENDED');
    expect(requeue.slice(0, 1600)).toContain('return ChannelEnd.HANDED_ON');
    expect(service).toMatch(
      /if \(end == ChannelEnd\.HANDED_ON\) return\s*settleEnvelopeDraw\(data, end == ChannelEnd\.ENDED\)/
    );
    // A generic banner posted while the seed is late is a DRAW the held frame redraws IN PLACE, so a
    // refused redelivery adds no second banner (`supersedes = stamp`).
    const handleChannel = service.slice(
      service.indexOf('private fun handleChannelMessage('),
      service.indexOf('private fun openSeedFrame(')
    );
    expect(handleChannel).toContain(
      'postChannelNotification(cacheKey, data, seedHeld = true, supersedes = stamp)'
    );
    expect(handleChannel).toContain('return ChannelEnd.ENDED');
    expect(handleChannel).not.toMatch(/^\s+return$/m);
    // The admission is NOT ledgered: it runs again on every redelivery and replay.
    const welcome = router.slice(
      router.indexOf('if (msgType == "welcome_request_pending")'),
      router.indexOf('if (data["isWelcome"] == "true")')
    );
    expect(welcome).not.toContain('EnvelopeDraw');
    // Its envelope id is read for ONE purpose: the run's own end settles or keeps the wake (AdmissionHold).
    expect(welcome).not.toContain('claimEnvelopeDraw');
    expect(welcome).toContain('val envelopeId = data[HeldFrames.ENVELOPE_KEY]');
    // Two books, each bounded on its own.
    expect(read(ANDROID_ANSWER.replace('WakeAnswer.kt', 'WakeReplayPasses.kt'))).toContain(
      'ENVELOPES("envelope_draws.json", ENVELOPE_CAP)'
    );
    // A live success settles the held copy of the same envelope; a replay goes through the same door.
    const fetched = service.slice(
      service.indexOf('private fun onWakeFetched('),
      service.indexOf('private fun countWake(')
    );
    expect(fetched).toContain(
      'EnvelopeRun.DRAWN_NOW, EnvelopeRun.HANDLED_NOW -> supersedeHeldWake(ref.id)'
    );
    expect(service).toMatch(
      /dispatchEnvelope\(WakeAnswer\.refOf\(held\.fields\)\?\.tag \?: "none", held\.frameKey, step\.fields, [^)]*\)/
    );
    expect(service).toContain('EnvelopeRun.HANDLED_NOW -> HeldFrames.Replay.HANDLED');
    // The failure line comes from the pure decision, asked with the foreground of NOW.
    expect(fetched).toContain(
      'WakeAnswer.failureLine(envelope, silent, MainActivity.isInForeground, mentionsOnly)'
    );
  });

  it('dispatchVerdict and routePush name the same types: a new branch in one fails until it is in the other (#4963)', () => {
    const service = read(ANDROID);
    const answer = read(ANDROID_ANSWER);
    const start = service.indexOf('private fun routePush(');
    const router = service.slice(start, service.indexOf('private fun runWithWakeLock(', start));
    const routed = new Set([...router.matchAll(/msgType == "([a-z_]+)"/g)].map((m) => m[1]));
    // The calls are the router's own, never an envelope; every other branch must be an envelope type.
    for (const own of ['call_ring', 'call_ring_end']) routed.delete(own);
    const envelopeTypes = new Set(routeTypes(answer));
    expect([...routed].sort()).toEqual([...envelopeTypes].sort());
    // ONE TABLE: the verdict, the ledger and the type list all read `ROUTES`, none spells a type.
    const verdict = answer.slice(
      answer.indexOf('fun dispatchVerdict('),
      answer.indexOf('fun query(')
    );
    expect(verdict).toContain('ROUTES[type]?.silent');
    expect(verdict).not.toMatch(/"(channel_read|welcome_request_pending|channel)"/);
    expect(answer).toContain(
      'fun ledgered(type: String?): Boolean = ROUTES[type]?.ledgered == true'
    );
    expect(answer).toContain('val ENVELOPE_TYPES: Set<String> get() = ROUTES.keys');
  });

  it('every type an envelope may carry has a branch in the Android router (WP-W4)', () => {
    const service = read(ANDROID);
    const answer = read(ANDROID_ANSWER);
    const types = routeTypes(answer);
    expect(types.sort()).toEqual(
      ['channel', 'channel_read', 'form_reminder', 'social', 'welcome_request_pending'].sort()
    );
    const start = service.indexOf('private fun routePush(');
    const router = service.slice(start, start + 30000);
    for (const type of types) {
      expect(router, `routePush has no branch for the envelope type ${type}`).toContain(
        `msgType == "${type}"`
      );
    }
  });

  it('the iOS extension dispatches it, and re-enters the same switch with what it fetched', () => {
    const nse = read(NSE);
    expect(nse).toMatch(/case "wake":\s*handleWake\(/);
    expect(nse).toContain('/api/mls/push/wake');
    expect(nse).toContain('dispatch(type: type, userInfo: merged, content: content)');
    // The run becomes the fetched frame's kind first, so [NSE_OUTCOME] keeps message vs channel.
    const fetched = nse.slice(nse.indexOf('case .frame(let fields):'));
    expect(fetched.indexOf('trace?.rekind(type)')).toBeGreaterThan(0);
    expect(fetched.indexOf('trace?.rekind(type)')).toBeLessThan(fetched.indexOf('dispatch(type:'));
    // Every failure cause is letter-only: an HTTP status is named, never written as its digits.
    expect(nse).not.toMatch(/\.failed\("http-\\\(status\)"\)/);
    expect(nse).toContain('noteCause("wake-\\(stage)")');
  });

  it('the iOS app fetches a silent one and hands it to the same background allowlist', () => {
    const app = read(IOS_APP);
    expect(app).toMatch(
      /isEqualToString:@"wake"\]\) \{\s*CanariHandleWakeBackgroundFrame\(data, done\);/
    );
    expect(app).toContain('/api/mls/push/wake');
    expect(app).toContain('CanariHandleBackgroundFrame(fields, done);');
    // Signed out is checked before anything is read, as every other reader of the mirror does.
    const helper = app.slice(
      app.indexOf('static void CanariHandleWakeBackgroundFrame(NSDictionary *data, void (^done)')
    );
    expect(helper.indexOf('CanariPushSignedOut()')).toBeGreaterThan(0);
    expect(helper.indexOf('CanariPushSignedOut()')).toBeLessThan(
      helper.indexOf('CanariRetrievePushSecret()')
    );
  });

  it('every failure is drawn as not loaded, in both languages, never as the generic text', () => {
    const fr = read('gen/android/app/src/main/res/values/strings.xml');
    const en = read('gen/android/app/src/main/res/values-en/strings.xml');
    for (const table of [fr, en]) expect(table).toContain('name="notif_wake_unavailable"');
    for (const lang of ['fr', 'en']) {
      const strings = read(`gen/apple/canari_NSE/${lang}.lproj/Localizable.strings`);
      expect(strings).toContain('"notif.wake.unavailable"');
      expect(strings).toContain('"notif.wake.gone"');
    }
  });
});
