import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * A HELD WAKE'S REPLAY (2026-12-03, review of #4398): the Android code that holds a wake-up push whose
 * fetch never reached the server and replays it once an event says the network may be back
 * (docs/wiki/frontend/mobile.md, "A wake-up push the network refused is held too"). The arithmetic is
 * JVM-tested and the races run on real threads (`HeldFramesTest`, `WakeLineShadeTest`,
 * `WakeReplayPassesTest`, `DrawnWakesTest`); what only the service's TEXT can show - which
 * function the replay goes through, on which thread, in which order - is read here, since Kotlin is
 * compiled only by its own toolchain.
 */
const tauri = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'src-tauri');
const read = (path: string) => readFileSync(join(tauri, path), 'utf8');
const SERVICE = 'gen/android/app/src/main/java/fr/emse/canari/CanariFirebaseMessagingService.kt';
const WORKER = 'gen/android/app/src/main/java/fr/emse/canari/HeldFrameWorker.kt';
const APP = 'gen/android/app/src/main/java/fr/emse/canari/CanariApplication.kt';

/** The body of the Kotlin function [name], up to the next member at the same indentation. */
function body(source: string, name: string): string {
  const start = source.indexOf(`fun ${name}(`);
  expect(start, `fun ${name} exists`).toBeGreaterThan(0);
  const rest = source.slice(start);
  const end = rest.search(/\n {4}(\/\*\*|private |internal |override |fun )/);
  return end < 0 ? rest : rest.slice(0, end);
}

describe("a held wake's replay", () => {
  const service = read(SERVICE);

  it('NEVER re-enters the live dispatcher: a frame already read posts nothing (MUST-FIX 1)', () => {
    const replay = body(service, 'replayWakeFrameOnLane');
    expect(replay).not.toContain('dispatchPush(');
    expect(replay).toContain('replayDecryptOnLane(');
    // The shared decrypt ends a refusal for good at CONSUMED, before any presentation.
    const decrypt = body(service, 'replayDecryptOnLane');
    expect(decrypt).toMatch(/is PushDecrypt\.RefusedForGood -> HeldFrames\.Replay\.CONSUMED\n/);
    expect(decrypt).toMatch(/is PushDecrypt\.Refused -> HeldFrames\.Replay\.NOT_READABLE\n/);
    // presentFrame is reached only for a message and for key material - never for a refusal.
    expect(decrypt.match(/presentFrame\(/g)).toHaveLength(2);
    // The held frame's replay is the same function: one copy.
    expect(body(service, 'replayHeldFrameOnLane')).toContain('replayDecryptOnLane(');
  });

  it('fetches OFF the lane through the arrival itself, and hands the frame over in its turn (SHOULD 2)', () => {
    // A pass (WakeReplayPasses) re-arrives each held wake through arriveHeldWake, into the arrival itself.
    expect(body(service, 'rearriveHeldWakes')).toContain('WAKE_PASSES.trigger(');
    expect(body(service, 'arriveHeldWake')).toContain('arriveWake(ref, held.fields');
    const arrive = body(service, 'arriveWake');
    expect(arrive).toContain('val ticket = WAKE_ORDER.arrive(');
    expect(arrive).toContain('WAKE_FETCH_POOL.execute');
    // The lane work is queued from inside the release, so it enters at the wake's place.
    expect(body(service, 'onHeldWakeFetched')).toContain(
      'runSerializedWithWakeLock("held_wake_replay")'
    );
    // The live push re-arrives the held wakes BEFORE it takes its own ticket.
    const received = body(service, 'onMessageReceived');
    expect(received.indexOf('rearriveHeldWakes("push")')).toBeGreaterThan(0);
    expect(received.indexOf('rearriveHeldWakes("push")')).toBeLessThan(
      received.indexOf('onWakePush(data)')
    );
    expect(received.indexOf('rearriveHeldWakes("push")')).toBeLessThan(
      received.indexOf('dispatchPush(data)')
    );
  });

  it('says each replay once, its fetch failure lines being debug in a replay (SHOULD 3)', () => {
    // The request itself (the wrapper around it only claims and settles the device's report counts).
    const fetch = body(service, 'fetchWakeFrameRequest');
    for (const line of ['no response (phase=', 'cannot open the connection', 'unreadable body']) {
      expect(fetch).toMatch(
        new RegExp(
          `if \\(replay\\) Log\\.d\\(TAG, "\\[PUSH_WAKE\\] ${line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`
        )
      );
    }
    expect(body(service, 'finishHeldWake')).toContain('HeldFrames.wakeLevel(replay)');
    // The pass is said once, with its counts.
    expect(body(service, 'sayPass')).toContain('HeldFrames.passLevel(replays, stopped)');
    // Said once every verdict is in, on the pass thread - never waiting on the lane's thread.
    expect(body(service, 'rearriveHeldWakes')).toContain('report.decided().whenCompleteAsync(');
  });

  it('watches the real recovery event, and waits for an unmetered network under Data Saver', () => {
    const watch = body(service, 'watchRecovery');
    expect(watch).toContain('registerDefaultNetworkCallback(');
    expect(watch).toContain('NetworkDiagnostics.recovery(');
    expect(watch).toContain('ACTION_RESTRICT_BACKGROUND_CHANGED');
    // Off the main thread both are delivered on: the pass thread.
    expect(watch.match(/onPassThread\("(network|data-saver)"\)/g)).toHaveLength(2);
    expect(body(service, 'sayPass')).toContain('watchRecovery()');
    expect(body(read(WORKER), 'replayWakes')).toContain('enqueueUnmetered(applicationContext)');
    expect(body(read(WORKER), 'enqueueUnmetered')).toContain('NetworkType.UNMETERED');
    // Nothing left to wait for once no wake is held.
    // ...from no lock: the pass thread, never under the store's lock or the wake order's monitor.
    expect(body(read(WORKER), 'cancelUnmeteredWhenIdle')).toContain(
      'cancelUniqueWork(UNMETERED_WORK)'
    );
    expect(read(WORKER)).toMatch(
      /fun settleWake\(context: Context, frame: HeldFrame\) = settle\(context, frame\)\n/
    );
    expect(body(service, 'cancelUnmeteredWhenIdle')).toContain('onPassThread("unmetered")');
  });

  it('posts and withdraws the not-loaded line only through the locked shade (SHOULD 4)', () => {
    // One call of the drawing function, and it is the shade's post.
    expect(service.match(/showWakeUnavailableNotification\(/g)).toHaveLength(2); // the definition and the shade
    expect(service).toContain(
      'override fun post(lineId: Long) = showWakeUnavailableNotification(mentionsOnly, lineId, queuedId)'
    );
    // The withdrawal and the settle are one locked step.
    expect(body(service, 'finishHeldWake')).toMatch(
      /synchronized\(HeldStore\.LOCK\) \{\s*wakeLineShade\(mentionsOnly = true\)\.withdrawIf\(/
    );
    // The store's lock is the shade's: the worker has no lock of its own.
    expect(read(WORKER)).not.toMatch(/STORE_LOCK/);
  });

  it('a process start hands every held frame back to its job (SHOULD 5)', () => {
    // Off the main thread: it reads the store.
    expect(read(APP)).toMatch(/Thread\(\{ HeldFrameWorker\.resumeAtStart\(this\) \}/);
    expect(body(read(WORKER), 'resumeAtStart')).toContain('enqueue(context, it)');
  });

  it('a wake is drawn once, whichever copy decrypts first, and its draw is recorded where it is posted', () => {
    const fetched = body(service, 'onWakeFetched');
    expect(fetched.indexOf('HeldFrameWorker.claimDraw(this, ref.id)')).toBeGreaterThan(0);
    expect(fetched.indexOf('HeldFrameWorker.claimDraw(this, ref.id)')).toBeLessThan(
      fetched.indexOf('dispatchPush(outcome.fields + (HeldFrames.LIVE_WAKE_KEY to ref.id))')
    );
    // The live draw is recorded at the POST, and the held copy settled only then; a frame stopped
    // before its post gives its claim back, in a finally, on the lane and before it. A post the
    // system refused and that was held for the replay travels with its claim (requeued).
    expect(body(service, 'handleMlsFrame')).toMatch(
      /val shown = presentLive\(data, silent, outcome, queuedMessageId, groupId\)\s*posted = shown\.stamp != 0L[\s\S]*?requeued = shown\.heldForReplay\s*\} finally \{\s*endLiveWakeClaim\(data, posted, requeued\)/
    );
    expect(body(service, 'endLiveWakeClaim')).toContain(
      'DrawnWakes.LiveEnd.RECORD -> onLiveWakePresented(data)'
    );
    expect(body(service, 'dispatchPush')).toMatch(
      /\} finally \{\s*if \(!toLane\.get\(\)\) giveBackLiveWake\(liveWake/
    );
    expect(body(service, 'routePush').indexOf('toLane?.set(true)')).toBeLessThan(
      body(service, 'routePush').indexOf('runSerializedWithWakeLock("fcm_decrypt")')
    );
    const presented = body(service, 'onLiveWakePresented');
    expect(presented.indexOf('HeldFrameWorker.markDrawn(this, queuedMessageId)')).toBeLessThan(
      presented.indexOf('supersedeHeldWake(queuedMessageId)')
    );
    const replay = body(service, 'replayWakeFrameOnLane');
    expect(replay.indexOf('HeldFrameWorker.claimDraw(this, held.frameKey)')).toBeLessThan(
      replay.indexOf('replayDecryptOnLane(')
    );
    // Another copy drawing it now: kept, its line untouched - never GONE.
    expect(replay).toContain(
      'DrawnWakes.Claim.DRAWING -> { postRetention.release(held.frameKey); return HeldFrames.Replay.DRAWING }'
    );
    expect(replay).toContain('HeldFrameWorker.markDrawn(this, held.frameKey)');
    expect(replay).toContain('HeldFrameWorker.releaseDraw(this, held.frameKey)');
    expect(fetched.indexOf('supersedeHeldWake(queuedMessageId)')).toBeLessThan(
      fetched.indexOf('dispatchPush(outcome.fields)')
    );
    expect(body(service, 'replayWakeFrameOnLane')).toMatch(
      /if \(!stillHeld\) \{\s*postRetention\.release\(held\.frameKey\)\s*return HeldFrames\.Replay\.GONE/
    );
  });
});
